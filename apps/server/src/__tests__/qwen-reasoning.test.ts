import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { characterInputSchema, chatInputSchema, enrichModel, isQwen3Model, presetInputSchema, providerInputSchema } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { seed } from '../db/seed.js';
import { createRepositories } from '../db/repositories/index.js';

let app: ReturnType<typeof createApp>;
let repos: ReturnType<typeof createRepositories>;
let dir: string;
let captured: Record<string, unknown>[];
let text: string;
const frame = (delta: object, finish_reason?: string) => 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tavern-qwen-'));
  const db = openDatabase();
  migrate(db);
  seed(db);
  repos = createRepositories(db);
  captured = [];
  text = frame({ content: '你好。' }, 'stop') + 'data: [DONE]\n\n';
  app = createApp(db, dir, async (_url, init) => {
    captured.push(JSON.parse(String(init?.body)));
    return new Response(text, { headers: { 'Content-Type': 'text/event-stream' } });
  });
});
afterEach(() => { app.closeDatabase(); rmSync(dir, { recursive: true, force: true }); });

function room(model: string, maxTokens = 8192) {
  const provider = repos.providers.insert({ ...providerInputSchema.parse({ name: 'Qwen', type: 'openai_compatible',
    base_url: 'https://qwen.test/v1', default_model: model }), models_cache: [], models_meta: [] });
  const preset = repos.presets.insert(presetInputSchema.parse({ name: 'Preset', sampler_params: { max_tokens: maxTokens } }));
  const character = repos.characters.insert(characterInputSchema.parse({ name: '角色' }));
  return repos.chats.insert(chatInputSchema.parse({ title: 'Qwen 对话', character_id: character.id, provider_id: provider.id, preset_id: preset.id,
    pacing_config: { reply_length: 'medium', dialogue_prefill: true } }));
}
async function send(id: string, input = {}) {
  const response = await app.request(`/api/chats/${id}/messages/stream`, { method: 'POST',
    body: JSON.stringify({ mode: 'send', content: '你好', ...input }) });
  expect(response.status).toBe(200);
  return response.text();
}

test.each(['Qwen_3.8_27B_Uncensored', 'vendor/Qwen_3.8_27B_Uncensored', 'Qwen-3.8-27B', 'qwen3.8-27b'])(
  '%s keeps the preset output budget rather than the 850-token dialogue cap', async model => {
    const chat = room(model);
    await send(chat.id);
    expect(captured[0].model).toBe(model);
    expect(captured[0].max_tokens).toBe(8192);
    // Reasoning models must not be forced to start as an assistant dialogue prefill.
    expect((captured[0].messages as { role: string }[]).at(-1)?.role).not.toBe('assistant');
  },
);

test('does not raise a user-selected token limit or apply Qwen thinking to unrelated model IDs', async () => {
  const chat = room('Qwen_3.8_27B_Uncensored', 2048);
  await send(chat.id);
  expect(captured[0].max_tokens).toBe(2048);
  expect(isQwen3Model('vendor/Qwen_3.8_27B_Uncensored')).toBe(true);
  expect(isQwen3Model('qwen2.5-32b')).toBe(false);
  expect(isQwen3Model('llama-qwen3-copy')).toBe(false);
  expect(isQwen3Model('qwen30')).toBe(false);
});

test('refreshes stale catalog-only reasoning flags without rediscovery or changing numeric limits', async () => {
  const model = 'Qwen_3.8_27B_Uncensored';
  const chat = room(model);
  repos.providers.update(chat.provider_id!, { models_meta: [{ id: model, context_window: 32768,
    max_output_tokens: 8192, supports_reasoning: false, source: 'catalog' }] });
  await send(chat.id);
  expect(captured[0].max_tokens).toBe(8192);
  const result = await app.request('/api/providers');
  const providers = await result.json();
  expect(providers[0].models_meta[0]).toMatchObject({ supports_reasoning: true, max_output_tokens: 8192 });
  expect(enrichModel({ id: model, context_window: 32768, max_output_tokens: 4096,
    supports_reasoning: false, source: 'api' })).toMatchObject({ supports_reasoning: false, max_output_tokens: 4096 });
});

test('reports reasoning-only length exhaustion instead of an empty successful response', async () => {
  text = frame({ reasoning_content: '思考中的文本' }) + frame({}, 'length') + 'data: [DONE]\n\n';
  const chat = room('Qwen_3.8_27B_Uncensored');
  const output = await send(chat.id);
  expect(output).toContain('REASONING_BUDGET_EXHAUSTED');
  expect(output).not.toContain('event: done');
  const saved = repos.chats.listActivePath(chat.id).at(-1)!;
  expect(saved.content).toBe('');
  expect(saved.metadata).toMatchObject({ status: 'error', reasoning: '思考中的文本', finishReason: 'length' });
  expect(captured).toHaveLength(1); // Never replay a billed generation automatically.
});

test('preserves a real answer when reasoning and body both arrive before the length limit', async () => {
  text = frame({ reasoning_content: '思考' }) + frame({ content: '她点点头。' }, 'length') + 'data: [DONE]\n\n';
  const chat = room('Qwen_3.8_27B_Uncensored');
  const output = await send(chat.id);
  expect(output).toContain('event: done');
  expect(output).not.toContain('REASONING_BUDGET_EXHAUSTED');
  expect(repos.chats.listActivePath(chat.id).at(-1)?.content).toBe('她点点头。');
});
