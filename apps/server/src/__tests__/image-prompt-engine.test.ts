import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ART_STYLE_OPTIONS, characterInputSchema } from '@tavern/shared';
import { createApp } from '../app.js';
import { solidPng } from '../core/card-parser/png-chunks.js';
import {
  STYLE_PROFILES, defaultNegativePrompt, detectImage, generateImage, resolveGifFrameSize, resolvePromptDialect, stylePromptFor,
} from '../core/image-gen/index.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { readEnv } from '../env.js';

let dir: string;
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let calls: { url: string; body: Record<string, unknown> }[];

const fixture = () => {
  db = openDatabase();
  migrate(db);
  return createApp(db, dir, async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ url: String(url), body });
    if (String(url).includes('/chat/completions')) {
      const payload = {
        prompt: '1girl, silver hair, amber eyes, dark trench coat, foggy alley, rim lighting',
        negative_prompt: 'bad anatomy, text, watermark',
        change_note: '已调整光影',
        extracted_anchor: 'silver hair, amber eyes, fitted dark trench coat, brass pocket watch',
      };
      const data = { choices: [{ delta: { content: JSON.stringify(payload) } }] };
      return new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n');
    }
    if (String(url).includes('/images/generations') && body.output_format === 'gif') {
      const gif = Buffer.from('47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b', 'hex');
      return Response.json({ data: [{ b64_json: gif.toString('base64') }] });
    }
    return Response.json({ data: [{ b64_json: solidPng().toString('base64') }] });
  }, undefined, readEnv({ TAVERN_MODE: 'local' }));
};

beforeEach(() => {
  calls = [];
  dir = mkdtempSync(join(tmpdir(), 'tavern-img-prompt-'));
  app = fixture();
});

afterEach(() => {
  app.closeDatabase();
  rmSync(dir, { recursive: true, force: true });
});

async function json(path: string, method = 'GET', body?: unknown) {
  const response = await app.request('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}

test('resolves prompt dialect, 8 built-in styles, and scoped negative prompts accurately', () => {
  expect(resolvePromptDialect({ type: 'comfyui', default_model: 'animagine.safetensors' })).toBe('booru_tags');
  expect(resolvePromptDialect({ type: 'openai_compatible', default_model: 'novelai-v4.5' })).toBe('booru_tags');
  expect(resolvePromptDialect({ type: 'openai_compatible', default_model: 'sdxl-turbo' })).toBe('booru_tags');
  expect(resolvePromptDialect({ type: 'openai_compatible', default_model: 'gpt-image-2.5-lite' })).toBe('natural');
  expect(resolvePromptDialect({ type: 'gemini', default_model: 'gemini-2.5-flash-image' })).toBe('natural');

  expect(ART_STYLE_OPTIONS).toHaveLength(8);
  for (const { value } of ART_STYLE_OPTIONS) {
    expect(STYLE_PROFILES[value].natural.length).toBeGreaterThan(30);
    expect(STYLE_PROFILES[value].booru_tags.length).toBeGreaterThan(20);
    expect(stylePromptFor(value, 'natural')).toBe(STYLE_PROFILES[value].natural);
    expect(stylePromptFor(value, 'booru_tags')).toBe(STYLE_PROFILES[value].booru_tags);
  }
  expect(defaultNegativePrompt('booru_tags', 'character')).toContain('multiple people');
  expect(defaultNegativePrompt('booru_tags', 'world')).toContain('foreground closeup portrait');
});

test('character art prompt adapts to booru_tags dialect and extracts clean visual anchor', async () => {
  await json('/providers', 'POST', {
    name: 'Text Mock', type: 'openai_compatible', base_url: 'https://text.test/v1', default_model: 'mock',
  });
  const nai = await json('/image-providers', 'POST', {
    name: 'NAI', type: 'openai_compatible', base_url: 'https://img.test/v1', default_model: 'novelai-v4.5', is_default: true,
  });
  const card = await json('/characters', 'POST', {
    name: '沈棠', description: '银发琥珀眸，穿黑色风衣，袖口别着黄铜怀表',
  });

  const promptRes = await json(`/characters/${card.id}/art/prompt`, 'POST', {
    target: 'portrait',
    style: 'ink_wash',
    image_provider_id: nai.id,
  });

  expect(promptRes).toMatchObject({
    fallback: false,
    dialect: 'booru_tags',
    negative_prompt: 'bad anatomy, text, watermark',
    extracted_anchor: 'silver hair, amber eyes, fitted dark trench coat, brass pocket watch',
  });
  const llmCall = calls.find((call) => call.url.includes('/chat/completions'))!;
  const messages = llmCall.body.messages as { content: string }[];
  expect(messages[0].content).toContain('Danbooru-style English image tags');
  expect(messages[0].content).toContain('extracted_anchor');
  expect(messages[0].content).toContain(STYLE_PROFILES.ink_wash.booru_tags);
});

test('scene illustration prompt injects persona appearance, group co-speakers, triggered lorebooks, userNotes, and supports one-line refinement', async () => {
  await json('/providers', 'POST', {
    name: 'Text Mock', type: 'openai_compatible', base_url: 'https://text.test/v1', default_model: 'mock',
  });
  await json('/image-providers', 'POST', {
    name: 'Painter', type: 'openai_compatible', base_url: 'https://img.test/v1', default_model: 'gpt-image-2.5-lite', is_default: true,
  });
  const repos = createRepositories(db);
  const persona = await json('/personas', 'POST', { name: '林栖', description: '黑发短袖白衬衫的青年调查员', is_default: true });
  const lorebook = await json('/lorebooks', 'POST', { name: '钟表行', description: '旧城区钟表街', is_global: false });
  await json(`/lorebooks/${lorebook.id}/entries`, 'POST', {
    name: '暗门阁楼', keys: ['阁楼', '怀表'], content: '堆满黄铜齿轮与老式挂钟的昏暗木质阁楼',
  });
  const speakerA = repos.characters.insert(characterInputSchema.parse({
    name: '邵迟', description: '高瘦青年，左眼戴单筒放大镜', embedded_lorebook_id: lorebook.id,
    extensions: { tavern_visual_anchor: 'short black hair, brass jeweler loupe' },
  }));
  const speakerB = repos.characters.insert(characterInputSchema.parse({
    name: '苏明', description: '穿灰呢大衣的女法医',
    extensions: { tavern_visual_anchor: 'shoulder-length dark hair, grey wool coat' },
  }));
  const chat = await json('/chats', 'POST', {
    character_id: speakerA.id,
    persona_id: persona.id,
    chat_mode: 'group',
    participant_ids: [speakerA.id, speakerB.id],
    active_lorebook_ids: [lorebook.id],
  });
  const msg = repos.chats.addMessage(
    chat.id,
    'assistant',
    '邵迟抬眼看向站在梯子旁的林栖和苏明，指尖敲了敲阁楼木桌上的黄铜怀表。',
    {},
    undefined,
    speakerA.id,
  );

  const drafted = await json(`/chats/${chat.id}/messages/${msg.id}/illustrate/prompt`, 'POST', {
    aspectRatio: '16:9',
    style: 'cinematic',
    userNotes: '突出黄铜怀表的特写反光',
  });
  expect(drafted).toMatchObject({ dialect: 'natural', style: 'cinematic' });

  const firstLlm = calls.find((call) => call.url.includes('/chat/completions'))!;
  const messages = firstLlm.body.messages as { content: string }[];
  expect(messages[0].content).toContain('Freeze ONE peak dramatic moment');
  expect(messages[0].content).toContain('Widescreen 16:9 cinematic narrative framing');
  const payload = JSON.parse(messages[1].content) as Record<string, unknown>;
  expect(payload.persona).toMatchObject({ name: '林栖', appearance: '黑发短袖白衬衫的青年调查员' });
  expect(payload.coSpeakers).toMatchObject([{ name: '苏明', visual_anchor: 'shoulder-length dark hair, grey wool coat' }]);
  expect(payload.triggeredLore).toMatchObject([{ name: '暗门阁楼', visual_lore: '堆满黄铜齿轮与老式挂钟的昏暗木质阁楼' }]);
  expect(payload.userNotes).toBe('突出黄铜怀表的特写反光');

  const idea = await json(`/chats/${chat.id}/messages/${msg.id}/illustrate/prompt`, 'POST', { refineInstruction: '改为雨夜' });
  expect(idea.changeNote).toBe('已调整光影');
  const grounded = JSON.parse((calls.at(-1)!.body.messages as {content:string}[])[1].content);
  expect(grounded).toMatchObject({modification_idea:'改为雨夜', visual_anchor:payload.visual_anchor, coSpeakers:payload.coSpeakers, triggeredLore:payload.triggeredLore});
  calls = [];
  const refined = await json(`/chats/${chat.id}/messages/${msg.id}/illustrate/prompt`, 'POST', {
    aspectRatio: '16:9',
    style: 'cinematic',
    basePrompt: 'Two investigators inspecting a brass pocket watch on a wooden attic table under warm lamp light',
    baseNegativePrompt: 'text, crowds',
    refineInstruction: '改成雨夜冷蓝色月光从天窗照进来',
  });
  expect(refined.prompt).toBeTruthy();
  expect(refined.changeNote).toBe('已调整光影');
  const refineLlm = calls[0].body.messages as { content: string }[];
  expect(refineLlm[0].content).toContain('minimal targeted edit');
  expect(JSON.parse(refineLlm[1].content)).toMatchObject({
    basePrompt: 'Two investigators inspecting a brass pocket watch on a wooden attic table under warm lamp light',
    baseNegativePrompt: 'text, crowds',
    refineInstruction: '改成雨夜冷蓝色月光从天窗照进来',
  });
});

test('passes custom negative prompt into ComfyUI workflow node 3', async () => {
  const png = solidPng();
  let capturedWorkflow: Record<string, { inputs?: Record<string, unknown> }> | undefined;
  const provider = {
    id: 'comfy', name: 'Comfy', type: 'comfyui' as const, base_url: 'http://127.0.0.1:8188',
    api_key: '', default_model: 'model.safetensors', default_style: 'anime', extra_headers: {},
    is_default: false, created_at: '', updated_at: '',
  };
  await generateImage(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/prompt') {
      capturedWorkflow = (JSON.parse(String(init?.body)) as { prompt: typeof capturedWorkflow }).prompt;
      return Response.json({ prompt_id: 'job-1' });
    }
    if (path === '/history/job-1') return Response.json({ 'job-1': { outputs: { '7': { images: [{ filename: 'out.png' }] } } } });
    return new Response(new Uint8Array(png));
  }, provider, '1girl, anime portrait', '3:4', AbortSignal.timeout(1000), 'extra fingers, cropped head');

  expect(capturedWorkflow?.['3']?.inputs?.text).toBe('extra fingers, cropped head');
});

const minimalGif = Buffer.from('47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b', 'hex');

test('detectImage, resolveGifFrameSize, and generateImage support optional native GPT GIFs', async () => {
  expect(detectImage(minimalGif)).toBe('gif');
  expect(detectImage(Buffer.from('GIF87a00000000'))).toBe('gif');
  expect(resolveGifFrameSize('1:1', 9)).toBe('768x768');
  expect(resolveGifFrameSize('16:9', 9)).toBe('896x512');
  expect(resolveGifFrameSize('3:4', 9)).toBe('576x768');
  expect(resolveGifFrameSize('16:9', 16)).toBe('768x432');

  const gptProvider = {
    id: 'gpt', name: 'GPT', type: 'openai_compatible' as const, base_url: 'https://api.openai.com/v1',
    api_key: '', default_model: 'gpt-image-2.6-sunburst', default_style: 'anime', extra_headers: {},
    is_default: true, created_at: '', updated_at: '',
  };
  let capturedBody: Record<string, unknown> | undefined;
  const staticRes = await generateImage(async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Response.json({ data: [{ b64_json: solidPng().toString('base64') }] });
  }, gptProvider, 'Quiet cafe window', '16:9', AbortSignal.timeout(1000));
  expect(staticRes.ext).toBe('png');
  expect(capturedBody?.output_format).toBeUndefined();

  const gifRes = await generateImage(async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Response.json({ data: [{ b64_json: minimalGif.toString('base64') }] });
  }, gptProvider, 'Steaming coffee', '16:9', AbortSignal.timeout(1000), undefined, {
    outputFormat: 'gif',
    frameCount: 12,
    frameDurationMs: 155,
  });
  expect(gifRes.ext).toBe('gif');
  expect(capturedBody).toMatchObject({
    model: 'gpt-image-2.6-sunburst',
    output_format: 'gif',
    frame_count: 12,
    frame_duration_ms: 160,
    size: '896x512',
  });

  const geminiProvider = { ...gptProvider, type: 'gemini' as const, base_url: 'https://generativelanguage.googleapis.com' };
  await expect(generateImage(async () => new Response(), geminiProvider, 'Steaming coffee', '1:1', AbortSignal.timeout(1000), undefined, {
    outputFormat: 'gif',
  })).rejects.toMatchObject({ status: 400, code: 'GIF_UNSUPPORTED_PROVIDER' });
});

test('persists and serves .gif chat illustrations and injects motion guide only when outputFormat is gif', async () => {
  await json('/providers', 'POST', {
    name: 'Text', type: 'openai_compatible', base_url: 'https://llm.test/v1', api_key: 'sk-text', default_model: 'gpt-4o', is_default: true,
  });
  await json('/image-providers', 'POST', {
    name: 'GPT', type: 'openai_compatible', base_url: 'https://api.openai.com/v1', api_key: 'sk-img', default_model: 'gpt-image-2.6-flare', is_default: true,
  });
  const repos = createRepositories(db);
  const card = repos.characters.insert(characterInputSchema.parse({ name: '伊芙', first_mes: '窗外微雨。' }));
  const chat = await json('/chats', 'POST', { character_id: card.id });
  const msg = repos.chats.addMessage(chat.id, 'assistant', '烛火微微晃动。');

  await json(`/chats/${chat.id}/messages/${msg.id}/illustrate/prompt`, 'POST', { aspectRatio: '16:9', style: 'anime' });
  const staticSys = (calls.at(-1)!.body.messages as { content: string }[])[0].content;
  expect(staticSys).toContain('ONE frozen keyframe');
  expect(staticSys).not.toContain('seamless loop');

  await json(`/chats/${chat.id}/messages/${msg.id}/illustrate/prompt`, 'POST', { aspectRatio: '16:9', style: 'anime', outputFormat: 'gif' });
  const gifSys = (calls.at(-1)!.body.messages as { content: string }[])[0].content;
  expect(gifSys).not.toContain('ONE frozen keyframe');
  expect(gifSys).not.toContain('single-frame');
  expect(gifSys).toContain('fixed camera');
  expect(gifSys).toContain('seamless loop');

  await json(`/characters/${card.id}/art/prompt`, 'POST', { target: 'portrait', style: 'anime', output_format: 'gif' });
  const charGifSys = (calls.at(-1)!.body.messages as { content: string }[])[0].content;
  expect(charGifSys).not.toContain('single-frame');
  expect(charGifSys).toContain('fixed camera');
  expect(charGifSys).toContain('seamless loop');

  const created = await json(`/chats/${chat.id}/messages/${msg.id}/illustrate`, 'POST', {
    prompt: 'Candlelight flickering gently in rain',
    aspectRatio: '16:9',
    outputFormat: 'gif',
    frameCount: 9,
    frameDurationMs: 200,
  });
  expect(created.asset_path).toMatch(/\.gif$/);
  const imgCall = calls.findLast((c) => c.url.includes('/images/generations'))!;
  expect(imgCall.body).toMatchObject({ output_format: 'gif', frame_count: 9, frame_duration_ms: 200, size: '896x512' });

  const assetRes = await app.request('/api/assets/' + created.asset_path);
  expect(assetRes.status).toBe(200);
  expect(assetRes.headers.get('content-type')).toBe('image/gif');
});
