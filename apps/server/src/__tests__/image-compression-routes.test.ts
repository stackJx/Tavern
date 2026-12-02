import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { saveCreatorDraftArt } from '../core/image-gen/art-files.js';
import { parseCharacterFile } from '../core/card-parser/index.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { readEnv } from '../env.js';

let dir: string;
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let png: Buffer;
const assetRoot = () => join(dir, 'assets');
const cacheRoot = () => join(dir, 'cache', 'image-webp');
const cacheFiles = () => existsSync(cacheRoot())
  ? readdirSync(cacheRoot(), { recursive: true }).map(String).filter((name) => name.endsWith('.webp')).sort() : [];
const noProvider = async () => { throw new Error('Image delivery must not call a provider'); };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tavern-image-compression-'));
  db = openDatabase(join(dir, 'tavern.db'));
  migrate(db);
  app = createApp(db, dir, noProvider, undefined, readEnv({ TAVERN_MODE: 'local' }));
  png = await sharp({ create: { width: 128, height: 128, channels: 4, background: { r: 32, g: 96, b: 160, alpha: 0.5 } } })
    .png({ compressionLevel: 0 }).toBuffer();
});
afterEach(() => {
  app.closeDatabase();
  rmSync(dir, { recursive: true, force: true });
});

function request(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  return app.request('/api' + path, { method, headers,
    body: body === undefined ? undefined : JSON.stringify(body) });
}
async function json(path: string, method = 'GET', body?: unknown, headers?: Record<string, string>) {
  const response = await request(path, method, body, headers);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}
async function draft() {
  const session = await json('/ai-assist/sessions', 'POST', { kind: 'character' });
  await json('/ai-assist/sessions/' + session.id, 'PATCH', { current_draft: {
    name: 'Compression fixture', description: 'A guide', personality: 'Curious', scenario: 'A tower', first_mes: 'Welcome',
  } });
  const path = saveCreatorDraftArt(assetRoot(), session.id, 'png', png);
  createRepositories(db).aiCreator.update(session.id, { draft_art_path: path });
  return { id: session.id as string, path, url: '/assets/' + path };
}
function expectImageHeaders(response: Response, type: string, length: number) {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe(type);
  expect(response.headers.get('content-length')).toBe(String(length));
  expect(response.headers.get('vary')?.toLowerCase().split(/\s*,\s*/)).toContain('accept');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
}

test('PNG requests negotiate a smaller lossless WebP, reuse its cache, and leave the original untouched', async () => {
  const image = await draft();
  expect(cacheFiles()).toEqual([]);
  const response = await request(image.url, 'GET', undefined, { Accept: 'image/webp' });
  const webp = Buffer.from(await response.arrayBuffer());
  expectImageHeaders(response, 'image/webp', webp.length);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(webp.length).toBeLessThan(png.length);
  expect((await sharp(webp).metadata()).format).toBe('webp');
  expect(await sharp(webp).raw().toBuffer()).toEqual(await sharp(png).raw().toBuffer());
  const files = cacheFiles();
  expect(files).toHaveLength(1);
  expect(readFileSync(join(cacheRoot(), files[0]))).toEqual(webp);
  const before = statSync(join(cacheRoot(), files[0]));
  const repeated = await request(image.url, 'GET', undefined, { Accept: 'image/webp' });
  expect(Buffer.from(await repeated.arrayBuffer())).toEqual(webp);
  expectImageHeaders(repeated, 'image/webp', webp.length);
  expect(cacheFiles()).toEqual(files);
  expect(statSync(join(cacheRoot(), files[0])).mtimeMs).toBe(before.mtimeMs);
  expect(readdirSync(join(assetRoot(), 'creator-drafts', image.id))).toEqual([image.path.split('/').at(-1)]);
  expect(readFileSync(join(assetRoot(), image.path))).toEqual(png);
  expect((await json('/ai-assist/sessions/' + image.id)).draft_art_path).toBe(image.path);
});

test('absent or disabled WebP acceptance and original=1 serve the exact PNG even with a warm cache', async () => {
  const image = await draft();
  for (const warm of [false, true]) {
    if (warm) await (await request(image.url, 'GET', undefined, { Accept: 'image/webp' })).arrayBuffer();
    for (const [query, headers] of [
      ['', {}],
      ['', { Accept: 'image/webp;q=0, image/png' }],
      ['?original=1', { Accept: 'image/webp' }],
    ] as const) {
      const response = await request(image.url + query, 'GET', undefined, headers);
      expectImageHeaders(response, 'image/png', png.length);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    }
    expect(cacheFiles()).toHaveLength(warm ? 1 : 0);
  }
  expect(readFileSync(join(assetRoot(), image.path))).toEqual(png);
});

test('non-PNG image assets are returned unchanged without a derived WebP cache entry', async () => {
  const image = await draft();
  const jpeg = await sharp(png).flatten({ background: '#ffffff' }).jpeg().toBuffer();
  const path = saveCreatorDraftArt(assetRoot(), image.id, 'jpg', jpeg);
  createRepositories(db).aiCreator.update(image.id, { draft_art_path: path });
  const response = await request('/assets/' + path, 'GET', undefined, { Accept: 'image/webp' });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('image/jpeg');
  expect(response.headers.get('content-length')).toBe(String(jpeg.length));
  expect(Buffer.from(await response.arrayBuffer())).toEqual(jpeg);
  expect(cacheFiles()).toEqual([]);
});

test('HEAD does not encode on a cold cache and has accurate headers if a cached variant is served', async () => {
  const image = await draft();
  const cold = await request(image.url, 'HEAD', undefined, { Accept: 'image/webp' });
  expectImageHeaders(cold, 'image/png', png.length);
  expect((await cold.arrayBuffer()).byteLength).toBe(0);
  expect(cacheFiles()).toEqual([]);
  const webp = Buffer.from(await (await request(image.url, 'GET', undefined, { Accept: 'image/webp' })).arrayBuffer());
  const files = cacheFiles();
  const warm = await request(image.url, 'HEAD', undefined, { Accept: 'image/webp' });
  const type = warm.headers.get('content-type');
  expect(['image/png', 'image/webp']).toContain(type);
  expectImageHeaders(warm, type!, type === 'image/webp' ? webp.length : png.length);
  expect((await warm.arrayBuffer()).byteLength).toBe(0);
  expect(cacheFiles()).toEqual(files);
});

test('the optional authentication lock rejects requests before cold or cached image delivery', async () => {
  const image = await draft();
  const setup = await request('/auth/setup', 'POST', { passcode: 'compression fixture passphrase' });
  expect(setup.status).toBe(200);
  const Cookie = setup.headers.get('set-cookie')!.split(';')[0];
  for (const warm of [false, true]) {
    if (warm) await (await request(image.url, 'GET', undefined, { Cookie, Accept: 'image/webp' })).arrayBuffer();
    for (const method of ['GET', 'HEAD']) {
      const response = await request(image.url, method, undefined, { Accept: 'image/webp' });
      expect(response.status).toBe(401);
      await response.arrayBuffer();
    }
    expect(cacheFiles()).toHaveLength(warm ? 1 : 0);
  }
  expect(readFileSync(join(assetRoot(), image.path))).toEqual(png);
});

test('missing and unreferenced creator images remain 404 and cannot populate the cache', async () => {
  const image = await draft();
  const unreferenced = saveCreatorDraftArt(assetRoot(), image.id, 'png', png);
  const unknownSession = saveCreatorDraftArt(assetRoot(), 'unknown-session', 'png', png);
  for (const path of [unreferenced, unknownSession, 'creator-drafts/' + image.id + '/art-missing.png']) {
    const response = await request('/assets/' + path, 'GET', undefined, { Accept: 'image/webp' });
    expect(response.status).toBe(404);
    await response.arrayBuffer();
  }
  expect(cacheFiles()).toEqual([]);
});

test('applying draft art preserves PNG asset paths and PNG/JSON character exports under WebP acceptance', async () => {
  const image = await draft();
  const applied = await json('/ai-assist/sessions/' + image.id + '/apply', 'POST');
  const character = applied.character;
  expect(character.avatar_path).toMatch(/\.png$/);
  const headers = { Accept: 'image/webp' };
  const preview = await request('/assets/' + character.avatar_path, 'GET', undefined, headers);
  expect(preview.headers.get('content-type')).toBe('image/webp');
  await preview.arrayBuffer();
  expect((await json('/characters/' + character.id, 'GET', undefined, headers)).avatar_path).toBe(character.avatar_path);
  const exportedJson = await request('/characters/' + character.id + '/export?format=json', 'GET', undefined, headers);
  expect(exportedJson.headers.get('content-type')).toContain('application/json');
  expect((await exportedJson.json()).data.name).toBe('Compression fixture');
  const exportedPng = await request('/characters/' + character.id + '/export?format=png', 'GET', undefined, headers);
  expect(exportedPng.headers.get('content-type')).toBe('image/png');
  const bytes = Buffer.from(await exportedPng.arrayBuffer());
  expect((await sharp(bytes).metadata()).format).toBe('png');
  expect(await sharp(bytes).raw().toBuffer()).toEqual(await sharp(png).raw().toBuffer());
  expect(parseCharacterFile('export.png', bytes).character.name).toBe('Compression fixture');
  expect(readFileSync(join(assetRoot(), character.avatar_path))).toEqual(png);
  expect(readFileSync(join(assetRoot(), image.path))).toEqual(png);
});
