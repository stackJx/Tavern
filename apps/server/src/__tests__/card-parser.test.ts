import { mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { maxEntryBytes, parseCharx } from '../core/card-parser/charx.js';
import { normalizeCard } from '../core/card-parser/normalize.js';
import { pngChunk, readPngCard, solidPng, writePngCard } from '../core/card-parser/png-chunks.js';
import { openDatabase } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { migrate } from '../db/migrations.js';

const v1 = { name: '旅人', description: 'Moonlit', first_mes: 'Come in.', tags: ['night'] };
const v2 = { spec: 'chara_card_v2', spec_version: '2.0', data: v1 };
const v3 = {
  spec: 'chara_card_v3', spec_version: '3.0',
  data: {
    ...v1, name: 'Moon keeper', nickname: 'Moon',
    assets: [{ uri: 'embedded://assets/main.png', type: 'icon', name: 'main', ext: 'png' }],
    character_book: { name: 'The moon', entries: [{ id: 7, keys: ['moon'], content: 'A hidden door' }] },
  },
};

function charx(extra = {}) {
  return Buffer.from(zipSync({
    './CARD.JSON': strToU8(JSON.stringify(v3)),
    'assets/first.png': solidPng(),
    'assets/main.png': solidPng(),
    'assets/ignored.svg': strToU8('<svg/>'),
    ...extra,
  }));
}

test('normalizes spec V1, V2, wrapped V2 and V3 including extension data', () => {
  for (const [input, spec] of [[v1, 'chara_card_v1'], [v2, 'chara_card_v2'], [{ data: v1 }, 'chara_card_v2']] as const) {
    expect(normalizeCard(input).character).toMatchObject({ ...v1, spec });
  }
  expect(normalizeCard(v3)).toMatchObject({
    character: { spec: 'chara_card_v3', extensions: { tavern_ccv3: { nickname: 'Moon' } } },
    characterBook: v3.data.character_book,
  });
});

test('prefers compressed ccv3 iTXt, replaces both card chunks, and writes IEEE CRC32', () => {
  const base = writePngCard(solidPng(), v2);
  const encoded = Buffer.from(Buffer.from(JSON.stringify(v3)).toString('base64'));
  const itxt = pngChunk('iTXt', Buffer.concat([Buffer.from('ccv3\0\x01\0\0\0'), deflateSync(encoded)]));
  const mixed = Buffer.concat([base.subarray(0, 33), itxt, base.subarray(33)]);
  expect(readPngCard(mixed)).toEqual(v3);
  const output = writePngCard(mixed, v2);
  expect(readPngCard(output)).toEqual(v2);
  expect(output.includes(Buffer.from('ccv3\0'))).toBe(false);
  expect(pngChunk('IEND', Buffer.alloc(0)).toString('hex')).toBe('0000000049454e44ae426082');
  output[40] ^= 1;
  expect(() => readPngCard(output)).toThrow('checksum');
});

test('extracts declared charx avatar and embedded lore while filtering media', () => {
  const card = parseCharx(charx());
  expect(card.avatar).toBe('assets/main.png');
  expect([...card.assets.keys()]).toEqual(['assets/first.png', 'assets/main.png']);
  expect(card.characterBook).toEqual(v3.data.character_book);
});

test.each(['../outside.png', '/outside.png', 'assets/../../outside.png', 'C:/outside.png', '\\outside.png'])(
  'rejects unsafe charx entry %s', (path) => {
    expect(() => parseCharx(charx({ [path]: Buffer.from([1]) }))).toThrow('Unsafe');
  },
);

test('accepts a small ZIP64 archive within the same extraction limits', () => {
  const standard = charx();
  const endOffset = standard.length - 22;
  const end = Buffer.from(standard.subarray(endOffset));
  const zip64 = Buffer.alloc(56);
  zip64.writeUInt32LE(0x06064b50, 0);
  zip64.writeBigUInt64LE(44n, 4);
  zip64.writeUInt16LE(45, 12);
  zip64.writeUInt16LE(45, 14);
  zip64.writeBigUInt64LE(BigInt(end.readUInt16LE(8)), 24);
  zip64.writeBigUInt64LE(BigInt(end.readUInt16LE(10)), 32);
  zip64.writeBigUInt64LE(BigInt(end.readUInt32LE(12)), 40);
  zip64.writeBigUInt64LE(BigInt(end.readUInt32LE(16)), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(endOffset), 8);
  locator.writeUInt32LE(1, 16);
  end.writeUInt16LE(0xffff, 8);
  end.writeUInt16LE(0xffff, 10);
  end.writeUInt32LE(0xffffffff, 12);
  end.writeUInt32LE(0xffffffff, 16);
  const archive = Buffer.concat([standard.subarray(0, endOffset), zip64, locator, end]);
  expect(parseCharx(archive).avatar).toBe('assets/main.png');
});

test('rejects inconsistent declared sizes before fflate extraction', () => {
  const archive = charx({ 'assets/oversized.png': Buffer.alloc(4096) });
  const name = Buffer.from('assets/oversized.png');
  const centralNameOffset = archive.lastIndexOf(name);
  archive.writeUInt32LE(16, centralNameOffset - 46 + 24);
  expect(() => parseCharx(archive)).toThrow('declared size');
});

test('rejects oversized individual and cumulative inflation before writing', () => {
  expect(() => parseCharx(charx({ 'assets/large.png': Buffer.alloc(maxEntryBytes + 1) }))).toThrow('extraction limit');
  const bytes = Buffer.alloc(maxEntryBytes);
  expect(() => parseCharx(charx({ 'assets/a.png': bytes, 'assets/b.png': bytes, 'assets/c.png': bytes }))).toThrow('extraction limit');
});

let directory: string;
let db: Database;
let app: ReturnType<typeof createApp>;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'tavern-cards-'));
  db = openDatabase();
  migrate(db);
  app = createApp(db, directory);
});
afterEach(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

function multipart(name: string, bytes: Buffer) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)]), name);
  return { method: 'POST', body: form };
}

test('imports charx, reads assets, edits metadata and bindings, exports PNG/JSON, and deletes assets', async () => {
  const imported = await app.request('/api/characters/import', multipart('card.charx', charx()));
  expect(imported.status).toBe(201);
  const card = await imported.json();
  expect(card).toMatchObject({ name: 'Moon keeper', embedded_lorebook_id: expect.any(String) });
  const asset = await app.request('/api/assets/' + card.avatar_path);
  expect(asset.status).toBe(200);
  expect(asset.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await asset.arrayBuffer())).toEqual(solidPng());

  const path = '/api/characters/' + card.id;
  const updated = await app.request(path, {
    method: 'PATCH',
    body: JSON.stringify({ name: 'New Moon', alternate_greetings: ['Good evening'], bound_lorebook_ids: [card.embedded_lorebook_id] }),
  });
  expect(updated.status).toBe(200);
  expect(await updated.json()).toMatchObject({
    name: 'New Moon', description: v1.description, alternate_greetings: ['Good evening'],
    lorebooks: [{ id: card.embedded_lorebook_id }],
  });
  expect(await (await app.request('/api/characters?q=moon&tag=night')).json()).toMatchObject([
    { first_mes_excerpt: v1.first_mes, lorebook_count: 1 },
  ]);
  const json = await app.request(path + '/export?format=json');
  const exported = await json.json();
  expect(exported).toMatchObject({ spec: 'chara_card_v2', data: { character_book: { entries: [{ keys: ['moon'] }] } } });
  const png = await app.request(path + '/export?format=png');
  expect(png.headers.get('content-type')).toBe('image/png');
  expect(readPngCard(Buffer.from(await png.arrayBuffer()))).toEqual(exported);
  const newAvatar = await app.request(path + '/avatar', multipart('new.png', solidPng()));
  expect(newAvatar.status).toBe(200);
  expect((await newAvatar.json()).avatar_path).not.toBe(card.avatar_path);
  expect((await app.request(path, { method: 'DELETE' })).status).toBe(200);
  expect((await app.request('/api/assets/' + card.avatar_path)).status).toBe(404);
});

test('creates manual cards, imports JSON/PNG, and rejects invalid asset paths', async () => {
  const manual = await app.request('/api/characters', { method: 'POST', body: JSON.stringify({ name: 'Manual' }) });
  expect(manual.status).toBe(201);
  const json = await app.request('/api/characters/import', multipart('first.json', Buffer.from(JSON.stringify(v1))));
  expect(await json.json()).toMatchObject({ spec: 'chara_card_v1', avatar_path: null });
  const png = await app.request('/api/characters/import', multipart('second.png', writePngCard(solidPng(), v2)));
  expect(png.status).toBe(201);
  const card = await png.json();
  await writeFile(join(directory, 'outside.png'), solidPng());
  await symlink(join(directory, 'outside.png'), join(directory, 'assets', card.id, 'link.png'));
  expect((await app.request(`/api/assets/${card.id}/link.png`)).status).toBe(404);
  expect((await app.request(`/api/assets/${card.id}/%2e%2e%2favatar.png`)).status).toBe(404);
  const invalid = await app.request('/api/characters/import', multipart('broken.png', Buffer.from('not a png')));
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_CARD' } });
});

test('preserves a referenced charx avatar and removes unreferenced replacements from disk', async () => {
  const card = await (await app.request('/api/characters/import', multipart('card.charx', charx()))).json();
  const route = '/api/characters/' + card.id + '/avatar';
  const first = await (await app.request(route, multipart('first.png', solidPng()))).json();
  const second = await (await app.request(route, multipart('second.png', solidPng()))).json();
  expect((await stat(join(directory, 'assets', card.avatar_path))).isFile()).toBe(true);
  await expect(stat(join(directory, 'assets', first.avatar_path))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await stat(join(directory, 'assets', second.avatar_path))).isFile()).toBe(true);
});

test('validates, serves, replaces and deletes persona avatars inside their own namespace', async () => {
  const create = (name: string) => app.request('/api/personas', { method: 'POST', body: JSON.stringify({ name }) });
  const persona = await (await create('First')).json();
  const other = await (await create('Second')).json();
  const route = '/api/personas/' + persona.id;
  expect((await app.request(route + '/avatar', multipart('bad.png', Buffer.from('invalid')))).status).toBe(400);
  const uploaded = await app.request(route + '/avatar', multipart('first.png', solidPng()));
  expect(uploaded.status).toBe(200);
  const first = await uploaded.json();
  const asset = await app.request('/api/assets/' + first.avatar_path);
  expect(asset.headers.get('x-content-type-options')).toBe('nosniff');
  expect(Buffer.from(await asset.arrayBuffer())).toEqual(solidPng());
  expect((await app.request('/api/assets/' + first.avatar_path.replace(persona.id, other.id))).status).toBe(404);
  expect((await app.request('/api/assets/personas/' + persona.id + '/%2e%2e%2fimage.png')).status).toBe(404);
  const second = await (await app.request(route + '/avatar', multipart('next.png', solidPng()))).json();
  await expect(stat(join(directory, 'assets', first.avatar_path))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await app.request(route, { method: 'DELETE' })).status).toBe(200);
  expect((await app.request('/api/assets/' + second.avatar_path)).status).toBe(404);
  await expect(stat(join(directory, 'assets', second.avatar_path))).rejects.toMatchObject({ code: 'ENOENT' });
});
