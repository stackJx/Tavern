import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync, zipSync } from 'fflate';
import { loadAuth } from '../auth/index.js';
import { recoverCreatorJobs } from '../ai-assist/creator-job-runner.js';
import { safeAssetPath } from '../card-parser/charx.js';
import { validateZipPayload, zipDirectory } from '../card-parser/zip-directory.js';
import { all, one, openDatabase } from '../../db/connection.js';
import type { Database } from '../../db/connection.js';
import type { LiveDatabase } from '../../db/live.js';
import { migrate, schemaVersion } from '../../db/migrations.js';

export const maxBackupBytes = 200 * 1024 * 1024;
const maxEntries = 20000;
const safeBackupPath = (name: string) => safeAssetPath(name) && name.split('/').every((segment) => !/[. ]$/.test(segment));

export function isDiskDatabase(live: LiveDatabase, dir: string) {
  const location = live.current().location();
  if (!location) return false;
  try { return realpathSync(location) === realpathSync(join(dir, 'tavern.db')); }
  catch { return false; }
}

export function exportBackup(db: Database, assets: string, includeSecrets: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'tavern-export-'));
  try {
    const file = join(dir, 'tavern.db');
    db.prepare('VACUUM INTO ?').run(file);
    if (!includeSecrets) {
      const copy = new DatabaseSync(file);
      try {
        copy.exec(`
          PRAGMA secure_delete = ON;
          UPDATE providers SET api_key = '', extra_headers_json = '{}';
          UPDATE tts_providers SET api_key = '', extra_headers_json = '{}';
          UPDATE image_providers SET api_key = '', extra_headers_json = '{}';
          DELETE FROM app_settings WHERE key IN ('auth_config', 'embedding_config', 'cloud_session_secret');
          DELETE FROM diagnostic_events;
          DELETE FROM telemetry_metrics;
          DELETE FROM image_jobs;
          VACUUM;
        `);
      } finally { copy.close(); }
    }
    const now = new Date();
    const manifest = Buffer.from(JSON.stringify({ version: 1, schemaVersion, exportedAt: now.toISOString(), includeSecrets }));
    let size = manifest.length;
    let count = 1;
    const files: Record<string, Uint8Array> = Object.create(null);
    files['manifest.json'] = manifest;
    function add(name: string, path: string) {
      size += lstatSync(path).size;
      if (size > maxBackupBytes || ++count > maxEntries) throw new Error('Backup exceeds the size limit');
      files[name] = readFileSync(path);
    }
    add('tavern.db', file);
    if (existsSync(assets) && lstatSync(assets).isDirectory()) {
      const dirs = [''];
      while (dirs.length) {
        const subdir = dirs.pop()!;
        for (const entry of readdirSync(join(assets, subdir), { withFileTypes: true })) {
          const path = subdir ? subdir + '/' + entry.name : entry.name;
          if (!safeBackupPath(path)) throw new Error('Unsafe local asset name');
          if (entry.isDirectory()) dirs.push(path);
          else if (entry.isFile()) add('assets/' + path, join(assets, path));
        }
      }
    }
    const result = zipSync(files);
    if (result.byteLength > maxBackupBytes) throw new Error('Backup ZIP exceeds the size limit');
    const stamp = now.toISOString().slice(0, 16).replaceAll('-', '').replace('T', '-').replace(':', '');
    return { bytes: result, filename: 'tavern-backup-' + stamp + '.zip' };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function unpackBackup(input: Buffer) {
  if (input.length > maxBackupBytes) throw new Error('Backup archive exceeds the size limit');
  const entries = zipDirectory(input, maxEntries);
  let size = 0;
  let index = 0;
  const seen = new Set<string>();
  const files = unzipSync(input, { filter(entry) {
    const raw = entry.name;
    const path = raw.replace(/\/$/, '');
    const key = path.normalize('NFC').toLowerCase();
    const standard = path === 'tavern.db' || path === 'manifest.json' || path === 'assets' || path.startsWith('assets/');
    if (!standard || !safeBackupPath(path) || seen.has(key)) throw new Error('Unsafe or duplicate backup ZIP path');
    if ((path === 'assets') !== raw.endsWith('/') && (path === 'assets' || path === 'tavern.db' || path === 'manifest.json')) {
      throw new Error('Invalid backup entry type');
    }
    seen.add(key);
    const checked = entries[index++];
    if (!checked || checked.size !== entry.size || checked.originalSize !== entry.originalSize
      || checked.compression !== entry.compression) throw new Error('Mismatched ZIP entry');
    size += checked.originalSize;
    if (size > maxBackupBytes) throw new Error('Extracted backup exceeds the size limit');
    validateZipPayload(input, checked);
    return !raw.endsWith('/');
  } });
  const bytes = files['tavern.db'];
  if (!bytes || !Buffer.from(bytes.subarray(0, 16)).equals(Buffer.from('SQLite format 3\0'))) throw new Error('SQLite header is missing');
  return files;
}

function validate(db: Database, current = false) {
  db.exec('PRAGMA trusted_schema = OFF');
  const tables = new Set(all(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map(({ name }) => name));
  const required = current ? ['characters', 'chats', 'messages', 'schema_migrations', 'providers', 'chat_memories', 'regex_scripts', 'app_settings', 'message_states', 'tts_providers', 'chat_participants', 'memory_vault', 'memory_vault_fts', 'image_providers', 'message_illustrations', 'users', 'invite_codes', 'user_usage_daily', 'security_audit_logs', 'ai_creator_sessions', 'ai_creator_turns', 'diagnostic_events', 'telemetry_metrics']
    : ['characters', 'chats', 'messages', 'schema_migrations', 'providers'];
  if (required.some((name) => !tables.has(name)) || one(db, "SELECT name FROM sqlite_master WHERE type IN ('trigger', 'view')")
    || one(db, 'PRAGMA quick_check')?.quick_check !== 'ok' || one(db, 'PRAGMA foreign_key_check')) {
    throw new Error('Invalid Tavern database');
  }
  if (Number(one(db, 'SELECT MAX(version) AS latest FROM schema_migrations')?.latest) > schemaVersion) throw new Error('Backup schema is newer than this app');
  if (current) {
    db.prepare('SELECT id, parent_id, swipes_json, metadata_json, speaker_character_id FROM messages LIMIT 0');
    db.prepare('SELECT id, memory_config_json, visual_config_json, active_leaf_message_id, chat_mode, group_config_json, vault_config_json, owner_user_id, pacing_config_json FROM chats LIMIT 0');
    db.prepare('SELECT id, api_key, extra_headers_json, models_meta_json, qwen_thinking_mode, qwen_thinking_transport FROM providers LIMIT 0');
    db.prepare('SELECT key, value_json FROM app_settings LIMIT 0');
    db.prepare('SELECT state_config_json, voice_config_json FROM characters LIMIT 0');
    db.prepare('SELECT state_enabled FROM chats LIMIT 0');
    db.prepare('SELECT message_id, swipe_index, chat_id, state_json, delta_json, errors_json, source, updated_at FROM message_states LIMIT 0');
    db.prepare('SELECT id, api_key, type, extra_headers_json FROM tts_providers LIMIT 0');
    db.prepare('SELECT chat_id, character_id, sort_order, talkativeness, muted FROM chat_participants LIMIT 0');
    db.prepare('SELECT id, api_key, extra_headers_json FROM image_providers LIMIT 0');
    db.prepare('SELECT id, character_id, scope, embedding_json FROM memory_vault LIMIT 0');
    db.prepare('SELECT memory_id FROM memory_vault_fts LIMIT 0');
    db.prepare('SELECT id, message_id, swipe_index, chat_id, asset_path FROM message_illustrations LIMIT 0');
    db.prepare('SELECT id, role, status, password_salt, password_hash FROM users LIMIT 0');
    db.prepare('SELECT owner_user_id FROM personas LIMIT 0');
    db.prepare('SELECT is_protected, is_published, hide_reasoning_for_players FROM characters LIMIT 0');
    db.prepare('SELECT exposed_to_players, allowed_models_json FROM providers LIMIT 0');
    db.prepare('SELECT owner_user_id, current_draft_json, locked_fields_json FROM ai_creator_sessions LIMIT 0');
    db.prepare('SELECT session_id, seq, draft_snapshot_json, changed_fields_json FROM ai_creator_turns LIMIT 0');
    db.prepare('SELECT cover_path, assets_json FROM lorebooks LIMIT 0');
    db.prepare('SELECT image_path FROM lorebook_entries LIMIT 0');
    db.prepare('SELECT draft_art_path FROM ai_creator_sessions LIMIT 0');
    db.prepare('SELECT id, level, source, fingerprint, request_id, breadcrumbs_json, resolved FROM diagnostic_events LIMIT 0');
    db.prepare('SELECT id, kind, status, dedupe_key, target_id, request_json, result_json, error_code FROM image_jobs LIMIT 0');
    db.prepare('SELECT id, session_id, request_id, input_hash, input_json, snapshot_json, provider_id, provider_signature, model, status, base_revision, result_json FROM creator_jobs LIMIT 0');
    db.prepare('SELECT id, kind, name, duration_ms, ttfb_ms, ok FROM telemetry_metrics LIMIT 0');
    loadAuth(db);
  }
}

export function stageBackup(dir: string, files: Record<string, Uint8Array>) {
  const staging = mkdtempSync(join(dir, '.restore-stage-'));
  try {
    const database = join(staging, 'tavern.db');
    const assets = join(staging, 'assets');
    mkdirSync(assets, { mode: 0o700 });
    writeFileSync(database, files['tavern.db'], { mode: 0o600, flag: 'wx' });
    const original = new DatabaseSync(database, { readOnly: true });
    try { validate(original); } finally { original.close(); }
    const next = openDatabase(database);
    try {
      migrate(next);
      validate(next, true);
      recoverCreatorJobs(next);
      next.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { next.close(); }
    for (const [name, bytes] of Object.entries(files)) {
      if (!name.startsWith('assets/')) continue;
      const target = join(staging, name);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, bytes, { mode: 0o600, flag: 'wx' });
    }
    return staging;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

export function installBackup(live: LiveDatabase, dir: string, staging: string, connect = openDatabase) {
  const database = join(dir, 'tavern.db');
  const assets = join(dir, 'assets');
  const before = live.current();
  if (!isDiskDatabase(live, dir)) throw new Error('Backup restore requires the standard disk database');
  const rollback = mkdtempSync(join(dir, '.restore-rollback-'));
  const oldDatabase = join(rollback, 'tavern.db');
  const oldAssets = join(rollback, 'assets');
  let installedDb = false;
  let installedAssets = false;
  let closed = false;
  let incoming: Database | undefined;
  let safeToClean = true;
  try {
    const checkpoint = one(before, 'PRAGMA wal_checkpoint(TRUNCATE)');
    if (checkpoint?.busy !== 0) throw new Error('Could not checkpoint the live database');
    before.close();
    closed = true;
    renameSync(database, oldDatabase);
    if (existsSync(assets)) renameSync(assets, oldAssets);
    renameSync(join(staging, 'tavern.db'), database);
    installedDb = true;
    renameSync(join(staging, 'assets'), assets);
    installedAssets = true;
    incoming = connect(database);
    validate(incoming, true);
    live.install(incoming);
  } catch (error) {
    safeToClean = false;
    incoming?.close();
    if (closed) {
      if (installedDb) {
        for (const suffix of ['', '-wal', '-shm']) rmSync(database + suffix, { force: true });
      }
      if (installedAssets) rmSync(assets, { recursive: true, force: true });
      if (existsSync(oldDatabase)) renameSync(oldDatabase, database);
      if (existsSync(oldAssets)) renameSync(oldAssets, assets);
      live.install(connect(database));
    }
    safeToClean = true;
    throw error;
  } finally {
    if (safeToClean) rmSync(rollback, { recursive: true, force: true });
  }
}
