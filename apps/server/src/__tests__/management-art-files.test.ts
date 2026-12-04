import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { lorebookInputSchema } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { exportBackup, stageBackup, unpackBackup } from '../core/backup/index.js';
import { solidPng } from '../core/card-parser/png-chunks.js';
import { copyCreatorArtToCharacter, saveCreatorDraftArt, saveLorebookArt } from '../core/image-gen/art-files.js';
import { one, openDatabase, run } from '../db/connection.js';
import { migrate, schemaVersion } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';

let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'tavern-world-test-')); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test('v9 upgrades in place and v10 backup stages the new columns and nested picture files', () => {
  const db = openDatabase(join(folder, 'tavern.db'));
  try {
    migrate(db);
    const book = createRepositories(db).lorebooks.insert(lorebookInputSchema.parse({ name: 'Original world' }));
    db.exec(`ALTER TABLE lorebooks DROP COLUMN cover_path; ALTER TABLE lorebooks DROP COLUMN assets_json;
      ALTER TABLE lorebook_entries DROP COLUMN image_path; ALTER TABLE ai_creator_sessions DROP COLUMN draft_art_path;`);
    run(db, 'DELETE FROM schema_migrations WHERE version = ?', 10);
    migrate(db);
    migrate(db);
    expect(schemaVersion).toBe(15);
    expect(one(db, 'SELECT name FROM schema_migrations WHERE version = 10')?.name).toBe('management_and_world_character_art');
    expect(createRepositories(db).lorebooks.get(book.id)).toMatchObject({ name: book.name, assets: [], cover_path: null });
    const root = join(folder, 'assets');
    const cover = saveLorebookArt(root, book.id, 'cover', 'png', solidPng());
    const preview = saveCreatorDraftArt(root, 'session', 'png', solidPng());
    createRepositories(db).lorebooks.update(book.id, { cover_path: cover });
    const staged = stageBackup(folder, unpackBackup(Buffer.from(exportBackup(db, root, false).bytes)));
    const restored = openDatabase(join(staged, 'tavern.db'));
    try {
      expect(one(restored, 'SELECT cover_path FROM lorebooks WHERE id = ?', book.id)?.cover_path).toBe(cover);
      expect(readFileSync(join(staged, 'assets', cover))).toEqual(solidPng());
      expect(readFileSync(join(staged, 'assets', preview))).toEqual(solidPng());
    } finally { restored.close(); }
    db.exec('ALTER TABLE ai_creator_sessions DROP COLUMN draft_art_path;');
    expect(() => stageBackup(folder, unpackBackup(Buffer.from(exportBackup(db, root, false).bytes)))).toThrow(/draft_art_path/);
  } finally { db.close(); }
});

test('art files use restricted modes and reject symlink aliases before writing', () => {
  const root = join(folder, 'assets');
  const preview = saveCreatorDraftArt(root, 'own', 'png', solidPng());
  expect(statSync(join(root, 'creator-drafts', 'own')).mode & 0o777).toBe(0o700);
  expect(statSync(join(root, preview)).mode & 0o777).toBe(0o600);
  const copy = copyCreatorArtToCharacter(root, preview, 'card');
  expect(copy).toMatch(/^card\/avatar-ai-/);
  mkdirSync(join(folder, 'outside'));
  symlinkSync(join(folder, 'outside'), join(root, 'lorebooks'));
  expect(() => saveLorebookArt(root, 'world', 'cover', 'png', solidPng())).toThrow();
  expect(existsSync(join(folder, 'outside', 'world'))).toBe(false);
  expect(() => saveCreatorDraftArt(root, '../outside', 'png', solidPng())).toThrow();
});
