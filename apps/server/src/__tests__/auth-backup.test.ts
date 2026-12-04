import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { unzipSync, zipSync } from 'fflate';
import { providerInputSchema } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { issueSession, loadAuth, verifySession } from '../core/auth/index.js';
import { installBackup, stageBackup } from '../core/backup/index.js';
import { solidPng } from '../core/card-parser/png-chunks.js';
import { one, openDatabase } from '../db/connection.js';
import { liveDatabase } from '../db/live.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

let dir: string;
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tavern-backup-test-'));
  db = openDatabase(join(dir, 'tavern.db'));
  migrate(db);
  seed(db);
  app = createApp(db, dir);
});
afterEach(() => {
  app.closeDatabase();
  rmSync(dir, { recursive: true, force: true });
});

function request(path: string, method = 'GET', body?: object, cookie?: string) {
  return app.request('/api' + path, {
    method, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    headers: cookie ? { Cookie: cookie } : {},
  });
}
function file(bytes: Uint8Array, name: string) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)]), name);
  return form;
}
const cookieOf = (response: Response) => response.headers.get('set-cookie')!.split(';')[0];

test('optional lock protects API/assets over HTTP and supports login, logout and rotation', async () => {
  expect((await request('/chats')).status).toBe(200);
  expect(await (await request('/auth/status')).json()).toEqual({ enabled: false, authenticated: true });
  const start = await request('/auth/setup', 'POST', { passcode: 'Lan key one' });
  const token = cookieOf(start);
  const cookie = start.headers.get('set-cookie')!;
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/SameSite=Lax/i);
  expect(cookie).toMatch(/Max-Age=2592000/i);
  expect(cookie).not.toMatch(/(?:^|;)\s*Secure(?:;|$)/i);
  expect((await request('/health')).status).toBe(200);
  for (const path of ['/chats', '/assets/backgrounds', '/backup/export']) {
    expect(await (await request(path)).json()).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });
  }
  expect((await request('/chats', 'GET', undefined, token + 'broken')).status).toBe(401);
  expect((await request('/chats', 'GET', undefined, token)).status).toBe(200);
  expect((await request('/auth/logout', 'POST', undefined, token)).headers.get('set-cookie')).toContain('Max-Age=0');
  const signedIn = await request('/auth/login', 'POST', { passcode: 'Lan key one' });
  expect(signedIn.status).toBe(200);
  const lock = loadAuth(db)!;
  expect(JSON.stringify(lock)).not.toContain('Lan key one');
  expect(verifySession(lock, issueSession(lock, 0), 30 * 86400_000)).toBe(false);
  const rotated = await request('/auth/setup', 'POST', { passcode: 'Lan key two', currentPasscode: 'Lan key one' }, cookieOf(signedIn));
  expect(rotated.status).toBe(200);
  expect((await request('/chats', 'GET', undefined, token)).status).toBe(401);
  expect((await request('/auth/disable', 'POST', { passcode: 'Lan key two' }, cookieOf(rotated))).status).toBe(200);
  expect((await request('/chats')).status).toBe(200);
});

test('login rejects the eleventh attempt without trusting forwarded addresses', async () => {
  await request('/auth/setup', 'POST', { passcode: 'real passphrase' });
  for (let i = 0; i < 10; i++) expect((await request('/auth/login', 'POST', { passcode: 'wrong' })).status).toBe(401);
  const throttled = await app.request('/api/auth/login', {
    method: 'POST', headers: { 'x-forwarded-for': '192.0.2.143' }, body: JSON.stringify({ passcode: 'real passphrase' }),
  });
  expect(throttled.status).toBe(429);
  expect(await throttled.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
});

test('background uploads accept images and reject invalid paths and media', async () => {
  const upload = await request('/assets/backgrounds', 'POST', file(solidPng(), 'test.png'));
  expect(upload.status).toBe(201);
  const background = await upload.json();
  expect(await (await request('/assets/backgrounds')).json()).toEqual([background]);
  const reader = await request('/assets/' + background.path);
  expect(reader.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await reader.arrayBuffer())).toEqual(solidPng());
  expect((await request('/assets/backgrounds/%2e%2e%2ffoo.png')).status).toBe(404);
  expect((await request('/assets/backgrounds', 'POST', file(Buffer.from('not png'), 'fake.png'))).status).toBe(400);
  expect((await request('/assets/' + background.path, 'DELETE')).status).toBe(200);
  expect((await request('/assets/' + background.path)).status).toBe(404);
});

test('hot backup default scrubs credentials including SQLite free pages and preserves the live connection', async () => {
  const key = 'BACKUP_TEST_KEY_123456';
  const repo = createRepositories(db);
  const provider = repo.providers.insert({
    ...providerInputSchema.parse({ name: 'Backup', type: 'openai_compatible', base_url: 'https://example.test', api_key: key,
      extra_headers: { 'X-Secret': 'HEADER_TEST_123' } }), models_cache: [], models_meta: [],
  });
  const ttsKey = 'BACKUP_TEST_TTS_TOKEN_123456';
  const tts = repo.ttsProviders.insert({
    name: 'Voice', type: 'openai_compatible', base_url: 'https://example.test/v1', api_key: ttsKey,
    extra_headers: { 'X-Secret': 'TTS_HEADER_TEST_123' }, default_model: 'tts-1', default_voice: 'alloy', is_default: true,
  });
  const imageKey = 'BACKUP_TEST_IMAGE_TOKEN_123456';
  const embeddingKey = 'BACKUP_TEST_EMBED_TOKEN_123456';
  repo.imageProviders.insert({
    name: 'Image', type: 'gemini', base_url: 'https://example.test/v1beta', api_key: imageKey,
    extra_headers: {}, default_model: 'mock', default_style: 'anime', is_default: true,
  });
  expect((await request('/settings/embedding', 'PUT', { api_key: embeddingKey })).status).toBe(200);
  const setup = await request('/auth/setup', 'POST', { passcode: 'Backup key' });
  const cookie = cookieOf(setup);
  const auth = loadAuth(db)!;
  const background = await (await request('/assets/backgrounds', 'POST', file(solidPng(), 'pic.png'), cookie)).json();
  for (const include of [false, true]) {
    const response = await request('/backup/export' + (include ? '?includeSecrets=true' : ''), 'GET', undefined, cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(/tavern-backup-\d{8}-\d{4}.zip/);
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Buffer.from(files['assets/' + background.path])).toEqual(solidPng());
    const sqlite = Buffer.from(files['tavern.db']);
    expect(sqlite.includes(Buffer.from(key))).toBe(include);
    expect(sqlite.includes(Buffer.from(ttsKey))).toBe(include);
    expect(sqlite.includes(Buffer.from(imageKey))).toBe(include);
    expect(sqlite.includes(Buffer.from(embeddingKey))).toBe(include);
    expect(sqlite.includes(Buffer.from('TTS_HEADER_TEST_123'))).toBe(include);
    expect(sqlite.includes(Buffer.from(auth.secretHex))).toBe(include);
    expect(sqlite.includes(Buffer.from('HEADER_TEST_123'))).toBe(include);
  }
  expect(repo.providers.get(provider.id)?.api_key).toBe(key);
  expect(repo.ttsProviders.get(tts.id)?.api_key).toBe(ttsKey);
  expect(loadAuth(db)?.enabled).toBe(true);
});

test('validates ZIP and SQLite before touching data, then installs a backed-up snapshot and its assets', async () => {
  const character = createRepositories(db).characters.list()[0];
  const provider = createRepositories(db).providers.insert({
    ...providerInputSchema.parse({ name: 'Thinking backup', type: 'openai_compatible', base_url: 'https://example.test', api_key: 'scrub-me',
      qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native' }), models_cache: [], models_meta: [],
  });
  const asset = await (await request('/assets/backgrounds', 'POST', file(solidPng(), 'image.png'))).json();
  const exported = await request('/backup/export');
  const bytes = new Uint8Array(await exported.arrayBuffer());
  for (const bad of [
    zipSync({ 'tavern.db': Buffer.from('invalid') }),
    zipSync({ ...unzipSync(bytes), 'assets/../outside.png': solidPng() }),
    zipSync({ ...unzipSync(bytes), 'tavern.db': Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(100)]) }),
  ]) {
    const result = await request('/backup/restore', 'POST', file(bad, 'bad.zip'));
    expect(result.status).toBe(400);
    expect((await request('/assets/' + asset.path)).status).toBe(200);
  }
  await request('/characters/' + character.id, 'PATCH', { name: 'Changed' });
  await request('/providers/' + provider.id, 'PATCH', { qwen_thinking_mode: 'enabled', qwen_thinking_transport: 'chat_template' });
  await request('/assets/' + asset.path, 'DELETE');
  expect((await request('/backup/restore', 'POST', file(bytes, 'restore.zip'))).status).toBe(200);
  expect(await (await request('/characters/' + character.id)).json()).toMatchObject({ name: character.name });
  expect(await (await request('/providers')).json()).toMatchObject([{ id: provider.id, qwen_thinking_mode: 'disabled', qwen_thinking_transport: 'native', has_api_key: false }]);
  expect(Buffer.from(await (await request('/assets/' + asset.path)).arrayBuffer())).toEqual(solidPng());
  expect((await request('/health')).status).toBe(200);
});

test('rolls back database and assets if reopening the installed database fails', () => {
  const snapshot = readFileSync(join(dir, 'tavern.db'));
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'original.txt'), 'live data');
  const staged = join(dir, 'backup.db');
  db.prepare('VACUUM INTO ?').run(staged);
  const stage = stageBackup(dir, { 'tavern.db': readFileSync(staged), 'assets/demo.txt': Buffer.from('backup data') });
  const live = liveDatabase(db);
  let attempts = 0;
  try {
    expect(() => installBackup(live, dir, stage, (path) => {
      if (++attempts === 1) throw new Error('Injected reopen failure');
      return openDatabase(path);
    })).toThrow('Injected reopen failure');
    expect(one(live.connection, 'SELECT name FROM characters LIMIT 1')).toBeTruthy();
    expect(readFileSync(join(dir, 'assets', 'original.txt'), 'utf8')).toBe('live data');
    expect(snapshot.length).toBeGreaterThan(0);
  } finally {
    live.current().close();
    // Restore the fixture's cleanup hook to an open connection.
    db = openDatabase(join(dir, 'tavern.db'));
    app = createApp(db, dir);
  }
});

test('uses forwarded HTTPS origin only when the proxy is explicitly trusted', async () => {
  const headers = { Origin: 'https://tavern.example.test', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'tavern.example.test' };
  const request = { method: 'POST', headers, body: JSON.stringify({ name: 'Proxy check' }) };
  expect((await app.request('/api/personas', request)).status).toBe(403);
  const { readEnv } = await import('../env.js');
  app = createApp(db, dir, undefined, undefined, readEnv({ TRUST_PROXY: 'true' }));
  expect((await app.request('/api/personas', request)).status).toBe(201);
  expect((await app.request('/api/personas', { ...request, headers: { ...headers, Origin: 'https://other.example.test' } })).status).toBe(403);
});

test('deleting a shared background clears every referring chat while keeping its other visuals', async () => {
  const { path, name } = await (await request('/assets/backgrounds', 'POST', file(solidPng(), 'backdrop.png'))).json();
  const character = createRepositories(db).characters.list()[0];
  const makeChat = async () => (await request('/chats', 'POST', { character_id: character.id, visual_config: { background_path: path, vn_mode: true } })).json();
  const a = await makeChat();
  const b = await makeChat();
  expect((await request('/assets/backgrounds/' + name, 'DELETE')).status).toBe(200);
  for (const { id } of [a, b]) expect((await (await request('/chats/' + id)).json()).visual_config)
    .toMatchObject({ background_path: null, vn_mode: true });
});

test('restore aborts and drains a running background embedding before switching databases', async () => {
  let start!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  let aborted = false;
  app = createApp(db, dir, async (_url, init) => {
    start();
    return new Promise((_, reject) => {
      init!.signal!.addEventListener('abort', () => { aborted = true; reject(new Error('Stopped')); }, { once: true });
    });
  });
  const snapshot = new Uint8Array(await (await request('/backup/export')).arrayBuffer());
  expect((await request('/settings/embedding', 'PUT', { enabled: true, base_url: 'http://local.test', model: 'mock' })).status).toBe(200);
  const character = createRepositories(db).characters.list()[0];
  expect((await request('/vault', 'POST', { character_id: character.id, title: 'Pending', content: 'Pending embedding' })).status).toBe(201);
  await started;
  expect((await request('/backup/restore', 'POST', file(snapshot, 'restore.zip'))).status).toBe(200);
  expect(aborted).toBe(true);
  expect(await (await request('/vault')).json()).toEqual([]);
});
