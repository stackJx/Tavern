import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { characterInputSchema, chatInputSchema, imageProviderSchema } from '@tavern/shared';
import { createApp } from '../app.js';
import { solidPng } from '../core/card-parser/index.js';
import { generateImage } from '../core/image-gen/index.js';
import type { Fetch } from '../core/providers/adapter.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';

let dir: string;
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let repo: ReturnType<typeof createRepositories>;
let chatId: string;
let fetcher: Fetch;
const png = solidPng();
const bodyOf = (bytes: Buffer) => new Uint8Array(bytes);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tavern-phase6-test-'));
  db = openDatabase();
  migrate(db);
  repo = createRepositories(db);
  const character = repo.characters.insert(characterInputSchema.parse({ name: 'Guide' }));
  chatId = repo.chats.insert(chatInputSchema.parse({ title: 'Story', character_id: character.id })).id;
  fetcher = async () => Response.json({ data: [{ b64_json: png.toString('base64') }] });
  app = createApp(db, dir, (...args) => fetcher(...args));
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const request = (path: string, method = 'GET', data?: unknown, headers?: Record<string, string>) =>
  app.request('/api' + path, { method, headers, body: data instanceof FormData ? data : data === undefined ? undefined : JSON.stringify(data) });
async function json(path: string, method = 'GET', data?: unknown) {
  const response = await request(path, method, data);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}
const room = () => '/chats/' + chatId;
const asset = (path: string) => '/assets/' + path.split('/').map(encodeURIComponent).join('/');
const fileExists = (path: string) => existsSync(join(dir, 'assets', path));
const setup = () => json('/image-providers', 'POST', {
  name: 'Local painter paint-key-secret', type: 'openai_compatible', base_url: 'http://local.test/v1',
  api_key: 'paint-key-secret', default_model: 'mock-model',
});

test('discovers image models with same-origin credentials and vendor-specific catalogs', async () => {
  const provider = await setup();
  repo.imageProviders.update(provider.id, { extra_headers: { 'x-extra': 'header-secret' } });
  const path = '/image-providers/models';
  const draft = { type: 'openai_compatible', base_url: 'http://local.test/v1/images/generations', provider_id: provider.id };
  const received: Array<[string, string | null, string | null]> = [];
  fetcher = async (url, init) => {
    const headers = new Headers(init?.headers);
    received.push([String(url), headers.get('authorization'), headers.get('x-extra')]);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
    return Response.json({ data: [{ id: 'text-model' }, { id: 'gpt-image-2.5-lite' },
      { id: 'novelai-v4.5' }, { id: 'qwen-image-2.1', name: 'Qwen Image' }, { id: 'paint-key-secret' }] });
  };
  expect(await json(path, 'POST', draft)).toEqual({ models: [
    { id: 'gpt-image-2.5-lite', isImage: true }, { id: 'novelai-v4.5', isImage: true },
    { id: 'qwen-image-2.1', label: 'Qwen Image', isImage: true }, { id: 'text-model', isImage: false },
  ] });
  await json(path, 'POST', { ...draft, base_url: 'http://other.test/v1/models' });
  await json(path, 'POST', { ...draft, api_key: '' });
  expect(received).toEqual([
    ['http://local.test/v1/models', 'Bearer paint-key-secret', 'header-secret'],
    ['http://other.test/v1/models', null, null],
    ['http://local.test/v1/models', null, null],
  ]);
  fetcher = async (url) => {
    expect(new URL(String(url)).pathname).toBe('/object_info/CheckpointLoaderSimple');
    return Response.json({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [['sdxl.safetensors']] } } } });
  };
  expect(await json(path, 'POST', { type: 'comfyui', base_url: 'http://local.test/prompt' }))
    .toEqual({ models: [{ id: 'sdxl.safetensors', isImage: true }] });
  fetcher = async (url, init) => {
    expect(new URL(String(url)).pathname).toBe('/v1beta/models');
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('gemini-secret');
    return Response.json({ models: [{ name: 'models/imagen-4' }, { name: 'models/gemini-pro' }] });
  };
  expect(await json(path, 'POST', { type: 'gemini', base_url: 'https://gemini.test/v1beta/models', api_key: 'gemini-secret' }))
    .toEqual({ models: [{ id: 'imagen-4', isImage: true }] });
});

test('returns a WebP test preview and reports redacted upstream details in image errors and diagnostics', async () => {
  const provider = await setup();
  const testPath = '/image-providers/' + provider.id + '/test';
  const preview = await json(testPath, 'POST');
  expect(preview).toMatchObject({ ok: true, format: 'png', bytes: png.length, durationMs: expect.any(Number) });
  expect(preview.previewDataUrl).toMatch(/^data:image\/webp;base64,UklGR/);
  const message = repo.chats.addMessage(chatId, 'assistant', 'A rainy alley.');
  const scene = room() + '/messages/' + message.id + '/illustrate';
  for (const [upstream, status, code] of [[400, 400, 'IMAGE_UPSTREAM_INVALID'], [401, 502, 'IMAGE_UPSTREAM_AUTH'],
    [429, 429, 'IMAGE_UPSTREAM_RATE_LIMIT']] as const) {
    fetcher = async () => Response.json({ error: { message: '不支持的模型：gpt-image-1\npaint-key-secret' } }, { status: upstream });
    for (const endpoint of [testPath, scene]) {
      const response = await request(endpoint, 'POST', {});
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error: { code, message: expect.stringContaining('不支持的模型：gpt-image-1 [redacted]') } });
    }
  }
  const logs = readFileSync(join(dir, 'logs', 'diagnostics.jsonl'), 'utf8');
  expect(logs).toContain('"upstream_message":"不支持的模型：gpt-image-1 [redacted]"');
  expect(logs).not.toContain('paint-key-secret');
});

test('masks image credentials, versions illustrations by swipe, clones assets and cleans files and background links', async () => {
  const provider = await setup();
  expect(provider).toMatchObject({ has_api_key: true, name: 'Local painter [redacted]' });
  expect(JSON.stringify(await json('/image-providers'))).not.toContain('paint-key-secret');
  const message = repo.chats.addMessage(chatId, 'assistant', 'In a rainy alley.');
  const path = room() + '/messages/' + message.id;
  const a = await json(path + '/illustrate', 'POST', { prompt: 'Scene' });
  expect(a).toMatchObject({ message_id: message.id, swipe_index: 0 });
  expect(fileExists(a.asset_path)).toBe(true);
  expect(Buffer.from(await (await request(asset(a.asset_path))).arrayBuffer())).toEqual(png);
  repo.chats.appendSwipe(chatId, message, {});
  repo.chats.updateMessage(chatId, message.id, 'Another scene');
  const b = await json(path + '/illustrate', 'POST', { prompt: 'Scene two' });
  expect(b.swipe_index).toBe(1);
  await json(room(), 'PATCH', { visual_config: { background_path: a.asset_path } });
  const clone = await json(room() + '/branches/clone', 'POST', { untilMessageId: message.id });
  expect(clone.illustrations.map(({ swipe_index }: { swipe_index: number }) => swipe_index)).toEqual([0, 1]);
  expect(fileExists(clone.visual_config.background_path)).toBe(true);
  expect(clone.visual_config.background_path).not.toBe(a.asset_path);
  await json(path + '/swipes/0', 'DELETE');
  expect(fileExists(a.asset_path)).toBe(false);
  expect((await request(asset(a.asset_path))).status).toBe(404);
  expect((await json(room())).visual_config.background_path).toBeNull();
  expect((await json(room())).illustrations).toMatchObject([{ id: b.id, swipe_index: 0 }]);
  const child = repo.chats.addMessage(chatId, 'assistant', 'Child');
  const c = await json(room() + '/messages/' + child.id + '/illustrate', 'POST', { prompt: 'Child' });
  await json(path, 'DELETE');
  expect(fileExists(b.asset_path)).toBe(false);
  expect(fileExists(c.asset_path)).toBe(false);
  await json('/chats/' + clone.id, 'DELETE');
  for (const art of clone.illustrations) expect(fileExists(art.asset_path)).toBe(false);
});

test('uses the scene and appearance in the image draft and rejects non-images, oversized files and unsafe download URLs', async () => {
  await setup();
  await json('/providers', 'POST', { name: 'Mock', type: 'openai_compatible', base_url: 'https://provider.test/v1',
    default_model: 'mock', models_meta: [], api_key: 'text-secret-key' });
  const message = repo.chats.addMessage(chatId, 'assistant', 'Rain and warm light');
  const path = room() + '/messages/' + message.id + '/illustrate';
  fetcher = async (_url, init) => {
    expect(String(init?.body)).toContain('Rain and warm light');
    const content = '{"prompt":"Warm lamplight text-secret-key paint-key-secret"}';
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n');
  };
  expect(await json(path + '/prompt', 'POST', {})).toMatchObject({ prompt: 'Warm lamplight [redacted] [redacted]', swipeIndex: 0 });
  for (const url of ['file:///etc/hosts', 'http://127.0.0.1:1234/test', 'http://[::1]/image']) {
    let external = false;
    fetcher = async (address) => {
      if (String(address).includes('/images/generations')) return Response.json({ data: [{ url }] });
      external = true;
      return new Response(bodyOf(png));
    };
    expect((await request(path, 'POST', { prompt: 'Rain' })).status).toBe(502);
    expect(external).toBe(false);
  }
  fetcher = async (address) => String(address).includes('/images/generations')
    ? Response.json({ data: [{ url: 'https://8.8.8.8/image' }] })
    : new Response('not an image');
  expect((await request(path, 'POST', { prompt: 'Rain' })).status).toBe(502);
  fetcher = async (address) => String(address).includes('/images/generations')
    ? Response.json({ data: [{ url: 'https://8.8.8.8/image' }] })
    : new Response(bodyOf(png), { headers: { 'Content-Length': String(16 * 1024 * 1024) } });
  expect((await request(path, 'POST', { prompt: 'Rain' })).status).toBe(502);
  expect(repo.chats.illustrations.list(chatId)).toEqual([]);
});

test('includes the speaking character’s visual anchor in illustration prompt refinement', async () => {
  await setup();
  await json('/providers', 'POST', { name: 'Mock', type: 'openai_compatible', base_url: 'https://provider.test/v1',
    default_model: 'mock', models_meta: [] });
  const base = repo.chats.get(chatId)!;
  repo.characters.update(base.character_id, { extensions: { tavern_visual_anchor: 'brown hair' } });
  const speaker = repo.characters.insert(characterInputSchema.parse({ name: 'Captain',
    extensions: { tavern_visual_anchor: ' silver hair,\n amber eyes  paint-key-secret ' } }));
  const message = repo.chats.addMessage(chatId, 'assistant', 'Rain and warm light', {}, undefined, speaker.id);
  fetcher = async (_url, init) => {
    const { messages } = JSON.parse(String(init?.body));
    expect(messages[0].content).toContain('features verbatim');
    expect(JSON.parse(messages[1].content)).toMatchObject({ character: 'Captain', visual_anchor: 'silver hair, amber eyes [redacted]' });
    expect(JSON.stringify(messages)).not.toContain('brown hair');
    expect(JSON.stringify(messages)).not.toContain('paint-key-secret');
    const content = '{"prompt":"Warm lamplight and a silver-haired captain."}';
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n');
  };
  expect(await json(room() + '/messages/' + message.id + '/illustrate/prompt', 'POST', {}))
    .toMatchObject({ prompt: 'Warm lamplight and a silver-haired captain.' });
});

test('supports Gemini content parts and ComfyUI prompt, history and view without following redirects', async () => {
  const provider = (type: string, default_model: string) => imageProviderSchema.parse({
    type, default_model, id: 'mock', name: 'mock', base_url: 'https://provider.test', api_key: 'paint-key', created_at: '', updated_at: '',
  });
  const signal = AbortSignal.timeout(500);
  const gemini = await generateImage(async (url, init) => {
    expect(String(url)).toContain('models/gemini-2.5-flash-image:generateContent');
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('paint-key');
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: png.toString('base64') } }] } }] });
  }, provider('gemini', 'gemini-2.5-flash-image'), 'A scene', '16:9', signal);
  expect(gemini.bytes).toEqual(png);
  const endpoints: string[] = [];
  const comfy = await generateImage(async (url, init) => {
    const path = new URL(String(url)).pathname;
    endpoints.push(path);
    expect(init?.redirect).toBe('error');
    if (path === '/prompt') return Response.json({ prompt_id: 'job' });
    if (path === '/history/job') return Response.json({ job: { outputs: { '7': { images: [{ filename: 'Tavern.png' }] } } } });
    return new Response(bodyOf(png));
  }, provider('comfyui', 'sd.safetensors'), 'A scene', '3:4', signal);
  expect(endpoints).toEqual(['/prompt', '/history/job', '/view']);
  expect(comfy.ext).toBe('png');
});

test('uploads valid atmosphere audio and serves closed, open and suffix ranges with validation', async () => {
  const wave = Buffer.from('RIFF0000WAVE0123456789abcdefghijklmnop');
  const upload = new FormData();
  upload.append('file', new File([bodyOf(wave)], '港口夜雨.wav', { type: 'audio/wav' }));
  const audio = await json('/assets/ambience', 'POST', upload);
  expect(audio.label).toBe('港口夜雨');
  const endpoint = asset(audio.path);
  for (const [range, start, end] of [['bytes=2-7', 2, 7], ['bytes=3-', 3, wave.length - 1],
    ['bytes=-4', wave.length - 4, wave.length - 1]] as const) {
    const response = await request(endpoint, 'GET', undefined, { Range: range });
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe('bytes ' + start + '-' + end + '/' + wave.length);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(wave.subarray(start, end + 1));
  }
  const invalid = await request(endpoint, 'GET', undefined, { Range: 'bytes=999-' });
  expect(invalid.status).toBe(416);
  expect(invalid.headers.get('Content-Range')).toBe('bytes */' + wave.length);
  const selected = await json(room(), 'PATCH', { visual_config: { ambience_path: audio.path, vn_mode: true } });
  expect(selected.visual_config).toMatchObject({ vn_mode: true, ambience_path: audio.path });
  await json(endpoint, 'DELETE');
  expect(fileExists(audio.path)).toBe(false);
  expect((await json(room())).visual_config.ambience_path).toBeNull();
});

test('uses OpenAI standard sizes across third-party openai_compatible gateways regardless of model prefix', async () => {
  const mkProvider = (default_model: string) => imageProviderSchema.parse({
    type: 'openai_compatible', default_model, id: 'mock', name: 'mock',
    base_url: 'https://relay.example.test/api/canvas/v1', api_key: 'paint-key', created_at: '', updated_at: '',
  });
  const sentSizes: Array<[string, string, string]> = [];
  const capture: Fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { model: string; size: string };
    sentSizes.push([body.model, body.size, 'ok']);
    return Response.json({ data: [{ b64_json: png.toString('base64') }] });
  };
  const signal = AbortSignal.timeout(500);
  for (const ratio of ['1:1', '16:9', '3:4'] as const) {
    await generateImage(capture, mkProvider('nano-banana-pro'), 'A scene', ratio, signal);
    await generateImage(capture, mkProvider('dall-e-3'), 'A scene', ratio, signal);
  }
  expect(sentSizes).toEqual([
    ['nano-banana-pro', '1024x1024', 'ok'],
    ['dall-e-3', '1024x1024', 'ok'],
    ['nano-banana-pro', '1536x1024', 'ok'],
    ['dall-e-3', '1792x1024', 'ok'],
    ['nano-banana-pro', '1024x1536', 'ok'],
    ['dall-e-3', '1024x1792', 'ok'],
  ]);
});
