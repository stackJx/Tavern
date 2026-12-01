import { mkdtempSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { cleanForSpeech } from '../core/tts/index.js';
import { audioCache, speechCacheKey } from '../core/tts/cache.js';
import type { Fetch } from '../core/providers/adapter.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';

let dir: string;
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let fetcher: Fetch;
let upstream: { url: URL; init?: RequestInit; body: Record<string, unknown> }[];
const secret = 'private-upstream-token';
const mp3 = Buffer.from('ID3 audio fixture');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tavern-p5-test-'));
  db = openDatabase();
  migrate(db);
  upstream = [];
  fetcher = async () => new Response(new Uint8Array(mp3), { headers: { 'Content-Type': 'audio/mpeg' } });
  app = createApp(db, dir, (url, init) => {
    upstream.push({ url: new URL(String(url)), init, body: JSON.parse(String(init?.body ?? '{}')) });
    return fetcher(url, init);
  });
});
afterEach(() => {
  db.close();
  rmSync(dir, { force: true, recursive: true });
});
const request = (path: string, method = 'GET', body?: unknown) =>
  app.request('/api' + path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
async function json(path: string, method?: string, body?: unknown) {
  const response = await request(path, method, body);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}
const sse = (parts: string[]) => new Response(parts.map((content) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n').join('') + 'data: [DONE]\n\n');

test('repairs a malformed AI draft once, masks split credentials and commits a lorebook only on confirmation', async () => {
  const provider = await json('/providers', 'POST', {
    type: 'openai_compatible', name: 'Mock', base_url: 'https://upstream.test', models_meta: [],
    default_model: 'mock', api_key: secret,
  });
  const entry = { name: 'Portal', keys: ['gate'], content: 'An ancient gate.', position: 'after_char' };
  const draft = {
    name: 'Hero', description: 'Keeper ' + secret, personality: 'Curious', scenario: 'Forest',
    first_mes: 'Hello!', alternate_greetings: ['Hello there.'], tags: ['Fantasy'], lore_entries: [entry],
  };
  fetcher = async () => upstream.length === 1 ? sse(['{malformed']) : sse(['```json\n' + JSON.stringify(draft).split(secret)[0] + secret.slice(0, 6),
    secret.slice(6) + JSON.stringify(draft).split(secret)[1] + '\n```']);
  const preview = await json('/ai-assist/character', 'POST', { idea: 'A keeper', provider_id: provider.id });
  expect(preview.description).toBe('Keeper [redacted]');
  expect(upstream).toHaveLength(2);
  expect(await json('/characters')).toEqual([]);
  expect(await json('/lorebooks')).toEqual([]);
  const saved = await json('/characters', 'POST', { ...preview, name: 'Edited' });
  expect(saved.name).toBe('Edited');
  const bookPath = '/lorebooks/' + saved.embedded_lorebook_id;
  expect((await json(bookPath)).entries).toMatchObject([entry]);
  fetcher = async () => sse([JSON.stringify({ entries: [entry] })]);
  const expansion = await json('/ai-assist/lorebook', 'POST', { topic: 'Magic gate', count: 1, character_id: saved.id });
  expect((await json(bookPath)).entries).toHaveLength(1);
  await json(bookPath + '/entries/batch', 'POST', expansion);
  expect((await json(bookPath)).entries).toHaveLength(2);
  fetcher = async () => sse(['{}']);
  expect((await request('/ai-assist/lorebook', 'POST', { topic: 'Invalid draft' })).status).toBe(502);
  expect(upstream).toHaveLength(5);
});

test('cleans Markdown, plot state blocks and optional narration before speech', () => {
  const input = '## Title\n*她转身* “**你好**，[朋友](https://example.org)。”\n```js\nconsole.log(3)\n```\n<tavern_state>{"ops":[]}</tavern_state>';
  expect(cleanForSpeech(input)).toBe('Title 她转身 “你好，朋友。”');
  expect(cleanForSpeech(input, 'dialogue_only')).toBe('你好，朋友。');
  expect(cleanForSpeech('*只叙事*', 'dialogue_only')).toBe('');
  expect(cleanForSpeech('```js\nnot speech')).toBe('');
});

test('masks TTS credentials, normalizes SiliconFlow voices and reuses identical cleaned audio', async () => {
  const saved = await json('/tts/providers', 'POST', { name: 'Mock ' + secret, api_key: secret, type: 'siliconflow' });
  expect(saved).toMatchObject({ name: 'Mock [redacted]', has_api_key: true });
  expect(JSON.stringify(await json('/tts/providers'))).not.toContain(secret);
  expect(saved).not.toHaveProperty('api_key');
  const path = '/tts/providers/' + saved.id;
  expect((await json(path, 'PATCH', { name: 'A' })).has_api_key).toBe(true);
  const first = await request('/tts/synthesize', 'POST', { text: '**你好**' });
  const second = await request('/tts/synthesize', 'POST', { text: '你好' });
  expect(first.headers.get('X-TTS-Cache')).toBe('MISS');
  expect(second.headers.get('X-TTS-Cache')).toBe('HIT');
  expect(Buffer.from(await second.arrayBuffer())).toEqual(mp3);
  expect(upstream).toHaveLength(1);
  expect(upstream[0].body).toMatchObject({ voice: 'FunAudioLLM/CosyVoice2-0.5B:alex', input: '你好', response_format: 'mp3' });
  expect(new Headers(upstream[0].init?.headers).get('Authorization')).toBe('Bearer ' + secret);
  const empty = await request('/tts/synthesize', 'POST', { text: '*旁白*', speak_mode: 'dialogue_only' });
  expect(empty.status).toBe(400);
  expect(await empty.json()).toMatchObject({ error: { code: 'EMPTY_SPEECH_TEXT' } });
  await json(path, 'PATCH', { base_url: 'http://127.0.0.1:7000/v1' });
  expect(createRepositories(db).ttsProviders.get(saved.id)?.api_key).toBe('');
  await json(path, 'DELETE');
  expect(await json('/tts/providers')).toEqual([]);
});

test('handles Fish Audio, browser speech and rejects non-audio upstream data', async () => {
  const fish = await json('/tts/providers', 'POST', { name: 'Fish', type: 'fish_audio', default_voice: 'reference', default_model: 's2-pro' });
  const result = await request('/tts/providers/' + fish.id + '/test', 'POST');
  expect(result.headers.get('Content-Type')).toBe('audio/mpeg');
  expect(upstream[0].url.pathname).toBe('/v1/tts');
  expect(upstream[0].body).toMatchObject({ reference_id: 'reference', format: 'mp3', prosody: { speed: 1 } });
  expect(new Headers(upstream[0].init?.headers).get('model')).toBe('s2-pro');
  fetcher = async () => new Response(secret, { headers: { 'Content-Type': 'text/plain' } });
  expect((await request('/tts/synthesize', 'POST', { text: 'Fish request' })).status).toBe(502);
  const browser = await json('/tts/providers', 'POST', { name: 'Local', type: 'browser', is_default: true, api_key: secret });
  expect(browser.has_api_key).toBe(false);
  expect(await json('/tts/synthesize', 'POST', { text: '**Browser**', speed: 1.2 })).toMatchObject({ browser: true, text: 'Browser', speed: 1.2 });
  expect(upstream).toHaveLength(2);
});

test('coalesces identical synthesis and evicts least recently used files before admitting new data', async () => {
  const cache = audioCache(dir, 10);
  const key = (text: string) => speechCacheKey('p', 'm', 'v', 1, text);
  let loads = 0;
  const load = async () => { loads++; return Buffer.from('audio'); };
  await Promise.all([cache(key('A'), load), cache(key('A'), load)]);
  await cache(key('B'), load);
  expect(loads).toBe(2);
  const old = new Date(2000, 0, 1);
  utimesSync(join(dir, key('A') + '.mp3'), old, old);
  await cache(key('C'), load);
  const files = readdirSync(dir);
  expect(files).toHaveLength(2);
  expect(files).not.toContain(key('A') + '.mp3');
  expect(files.reduce((sum, file) => sum + statSync(join(dir, file)).size, 0)).toBe(10);
});
