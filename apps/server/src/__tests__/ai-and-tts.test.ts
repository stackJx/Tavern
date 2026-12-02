import { mkdtempSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { QWEN_AUDIO_31_MODEL } from '@tavern/shared';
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
  const first = await request('/tts/synthesize', 'POST', { text: '“**你好**”', instructions: '请用轻声低语' });
  const second = await request('/tts/synthesize', 'POST', { text: '“你好”' });
  expect(first.headers.get('X-TTS-Cache')).toBe('MISS');
  expect(second.headers.get('X-TTS-Cache')).toBe('HIT');
  expect(Buffer.from(await second.arrayBuffer())).toEqual(mp3);
  expect(upstream).toHaveLength(1);
  expect(upstream[0].body).toMatchObject({ voice: 'FunAudioLLM/CosyVoice2-0.5B:alex', input: '你好', response_format: 'mp3' });
  expect(upstream[0].body).not.toHaveProperty('instructions');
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
  expect((await request('/tts/synthesize', 'POST', { text: '“Fish request”' })).status).toBe(502);
  const browser = await json('/tts/providers', 'POST', { name: 'Local', type: 'browser', is_default: true, api_key: secret });
  expect(browser.has_api_key).toBe(false);
  expect(await json('/tts/synthesize', 'POST', { text: '“**Browser**”', speed: 1.2 })).toMatchObject({ browser: true, text: 'Browser', speed: 1.2 });
  expect(upstream).toHaveLength(2);
});

test('Qwen speaks only dialogue, follows the message swipe state and caches audio by instructions', async () => {
  await json('/tts/providers', 'POST', {
    type: 'openai_compatible', name: 'TTS fixture', base_url: 'https://upstream.test',
    default_model: QWEN_AUDIO_31_MODEL, default_voice: 'longanhuan_v3.1', api_key: secret,
  });
  const text = '她转过身。 “我在这里。”';
  const character = await json('/characters', 'POST', { name: 'Speaker', first_mes: text });
  expect(character.voice_config).toMatchObject({ speak_mode: 'dialogue_only', emotion_mode: 'auto', voice_style: '' });
  const chat = await json('/chats', 'POST', { character_id: character.id });
  const { id: messageId } = chat.messages[0];
  const { chats } = createRepositories(db);
  const saveMood = (swipe_index: number, mood: string) => chats.states.save({
    message_id: messageId, swipe_index, chat_id: chat.id, state: { mood }, delta: {}, errors: [], source: 'auto',
  });
  saveMood(0, '悲伤');
  saveMood(1, '生气');
  const body = { chatId: chat.id, messageId, text };
  const empty = await request('/tts/synthesize', 'POST', { ...body, text: '*她转过身*' });
  expect(empty.status).toBe(400);
  expect(await empty.json()).toMatchObject({ error: { code: 'EMPTY_SPEECH_TEXT' } });
  expect(upstream).toHaveLength(0);

  const first = await request('/tts/synthesize', 'POST', body);
  expect(first.headers.get('X-TTS-Emotion')).toBe(encodeURIComponent('委屈哽咽'));
  expect(first.headers.get('X-TTS-Emotion-Source')).toBe('heuristic');
  expect(first.headers.get('X-TTS-Cache')).toBe('MISS');
  expect(upstream[0].body).toMatchObject({ input: '我在这里。', instructions: expect.stringContaining('哭腔') });
  expect(new Headers(upstream[0].init?.headers).get('Accept')).toBe('*/*');
  expect((await request('/tts/synthesize', 'POST', body)).headers.get('X-TTS-Cache')).toBe('HIT');

  chats.appendSwipe(chat.id, chats.getMessage(chat.id, messageId)!, {});
  chats.updateMessage(chat.id, messageId, text);
  const angry = await request('/tts/synthesize', 'POST', body);
  expect(angry.headers.get('X-TTS-Emotion')).toBe(encodeURIComponent('愤怒质问'));
  expect(angry.headers.get('X-TTS-Cache')).toBe('MISS');
  expect(upstream[1].body.instructions).toContain('怒意');
  await request('/tts/synthesize', 'POST', { ...body, speak_mode: 'all', emotion_mode: 'off' });
  expect(upstream[2].body).toMatchObject({ input: text });
  expect(upstream[2].body).not.toHaveProperty('instructions');
  expect(upstream).toHaveLength(3);
});

test('normalizes streaming WAV audio for provider previews and cached synthesis', async () => {
  const wav = Buffer.alloc(60);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(0xffffffff, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('JUNK', 36);
  wav.writeUInt32LE(1, 40);
  wav.write('data', 46);
  wav.writeUInt32LE(0xffffffff, 50);
  fetcher = async () => new Response(new Uint8Array(wav), { headers: { 'Content-Type': 'audio/x-wav' } });
  const provider = await json('/tts/providers', 'POST', {
    type: 'openai_compatible', name: 'WAV fixture', default_model: QWEN_AUDIO_31_MODEL,
    extra_headers: { aCcEpT: 'audio/wav' }, base_url: 'https://upstream.test',
  });
  const preview = await request('/tts/providers/' + provider.id + '/test', 'POST');
  expect(upstream[0].body.instructions).toBe('语气自然亲切、略带笑意');
  expect(new Headers(upstream[0].init?.headers).get('Accept')).toBe('audio/wav');
  for (const response of [preview, await request('/tts/synthesize', 'POST', { text: '“好。”' }),
    await request('/tts/synthesize', 'POST', { text: '“好。”' })]) {
    expect(response.headers.get('Content-Type')).toBe('audio/wav');
    const data = Buffer.from(await response.arrayBuffer());
    expect(data.readUInt32LE(4)).toBe(52);
    expect(data.readUInt32LE(50)).toBe(6);
  }
  expect(upstream).toHaveLength(2);
});

test('uses the chat model for optional direction and falls back to the speaking turn’s ancestors for state', async () => {
  const director = await json('/providers', 'POST', {
    type: 'openai_compatible', name: 'Director fixture', base_url: 'https://director.test', default_model: 'default-model',
    api_key: secret,
  });
  await json('/tts/providers', 'POST', {
    type: 'openai_compatible', name: 'Speech fixture', base_url: 'https://upstream.test',
    default_model: QWEN_AUDIO_31_MODEL, default_voice: 'longanhuan_v3.1', api_key: secret,
  });
  const character = await json('/characters', 'POST', {
    name: 'Speaker', first_mes: '“你好。”', voice_config: { emotion_mode: 'llm' },
  });
  const chat = await json('/chats', 'POST', { character_id: character.id, provider_id: director.id, model_override: 'scene-model' });
  const { chats } = createRepositories(db);
  const text = '她微微一笑。“回来啦。”';
  const speaking = chats.addMessage(chat.id, 'assistant', text);
  const later = chats.addMessage(chat.id, 'assistant', '“再见。”');
  for (const [messageId, mood] of [[chat.messages[0].id, '温柔'], [later.id, '生气']]) {
    chats.states.save({ message_id: messageId, swipe_index: 0, chat_id: chat.id, state: { mood }, delta: {}, errors: [], source: 'auto' });
  }
  const instructions = '把声音放轻，用平稳舒缓的语气说完这句话。';
  fetcher = async (url) => new URL(String(url)).hostname === 'director.test'
    ? sse([JSON.stringify({ emotion: '温柔关切', instructions })])
    : new Response(new Uint8Array(mp3), { headers: { 'Content-Type': 'audio/mpeg' } });
  const response = await request('/tts/synthesize', 'POST', { chatId: chat.id, messageId: speaking.id, text });
  expect(response.headers.get('X-TTS-Emotion-Source')).toBe('llm');
  const direction = upstream.find(({ url }) => url.pathname.endsWith('/chat/completions'));
  expect(direction?.body.model).toBe('scene-model');
  expect(direction?.body.messages).toEqual(expect.arrayContaining([
    { role: 'user', content: expect.stringContaining('"moods":["温柔"]') },
  ]));
  expect(upstream.find(({ url }) => url.pathname.endsWith('/audio/speech'))?.body).toMatchObject({ input: '回来啦。', instructions });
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
