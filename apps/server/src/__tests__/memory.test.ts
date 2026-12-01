import { chatInputSchema, memoryConfigSchema, providerInputSchema, tokenCounter } from '@tavern/shared';
import type { Chat, PromptMessage, PromptPreview } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { evaluateCompactionTrigger } from '../core/memory/index.js';
import type { Fetch } from '../core/providers/adapter.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

let db: ReturnType<typeof openDatabase>;
let repos: ReturnType<typeof createRepositories>;
let app: ReturnType<typeof createApp>;
let upstream: Fetch;
const key = 'secret-memory-test-12345';

function events(...text: string[]) {
  return new Response(text.map((content) =>
    'data: ' + JSON.stringify({ choices: [{ delta: { content, reasoning_content: 'hidden upstream thought' } }] }) + '\n\n'
  ).join('') + 'data: [DONE]\n\n');
}

beforeEach(() => {
  db = openDatabase();
  migrate(db);
  seed(db);
  repos = createRepositories(db);
  upstream = async () => events('## 核心事实与锁定设定\n摘要');
  app = createApp(db, undefined, (...args) => upstream(...args));
});
afterEach(() => db.close());

function setup(config: Partial<Chat['memory_config']> = {}, context = 1400) {
  const provider = repos.providers.insert({
    ...providerInputSchema.parse({
      name: 'Mock', type: 'openai_compatible', base_url: 'https://test.example', default_model: 'test',
      api_key: key, is_default: true,
    }),
    models_cache: ['test'],
    models_meta: [{ id: 'test', source: 'api', context_window: context, max_output_tokens: 200 }],
  });
  const character = repos.characters.list()[0];
  const chat = repos.chats.insert(chatInputSchema.parse({
    title: 'Memory', character_id: character.id, provider_id: provider.id,
    memory_config: { keep_recent_messages: 2, min_messages_to_compact: 4, ...config },
  }));
  return { chat, provider };
}
const call = (id: string, suffix = '', method = 'GET', body?: object) =>
  app.request('/api/chats/' + id + suffix, { method, body: body && JSON.stringify(body) });
async function ok(id: string, suffix: string, method = 'GET', body?: object) {
  const response = await call(id, suffix, method, body);
  const data = await response.json();
  expect(response.ok, JSON.stringify(data)).toBe(true);
  return data;
}
function add(id: string, label: string, count: number, parent?: string | null) {
  return Array.from({ length: count }, (_, index) =>
    repos.chats.addMessage(id, index % 2 ? 'assistant' : 'user', label + ' ' + index, { reasoning: 'historical-private-thought' },
      index === 0 ? parent : undefined));
}

const stats = (totalTokens: number, droppedMessagesCount = 0): PromptPreview['stats'] => ({
  totalTokens, droppedMessagesCount, contextWindow: 1100, maxResponseTokens: 100, contextSource: 'model',
  fixedTokens: 0, historyTokens: 0, loreTokens: 0, memoryTokens: 0, vaultTokens: 0, compactedMessagesCount: 0,
});

test('72 percent waterline, trimming fallback and minimum eligible count are independent', () => {
  const config = memoryConfigSchema.parse({});
  expect(evaluateCompactionTrigger(config, 14, -1, stats(719))).toMatchObject({ needsCompact: false, reason: 'none', uncompactedCount: 8 });
  expect(evaluateCompactionTrigger(config, 14, -1, stats(720))).toMatchObject({ needsCompact: true, reason: 'watermark', occupancyRatio: 0.72 });
  expect(evaluateCompactionTrigger(config, 14, -1, stats(500, 1))).toMatchObject({ needsCompact: true, reason: 'dropped' });
  expect(evaluateCompactionTrigger(config, 13, -1, stats(800, 3)).needsCompact).toBe(false);
  expect(evaluateCompactionTrigger({ ...config, enabled: false }, 14, -1, stats(800, 3)).needsCompact).toBe(false);
});

test('isolates branch memory, skips only the covered prefix and supports legacy and disabled memory slots', async () => {
  const { chat } = setup();
  const root = add(chat.id, 'Shared', 1)[0];
  const a = add(chat.id, 'A', 7, root.id);
  upstream = async () => events('Summary only on A');
  const result = await ok(chat.id, '/memory/compact', 'POST', { force: true });
  expect(result.memory).toMatchObject({ summary: 'Summary only on A', covered_until_message_id: a[4].id, covered_message_count: 6 });
  const preview = async () => ok(chat.id, '/preview-prompt', 'POST', { draftUserMessage: 'Draft' }) as Promise<PromptPreview>;
  let assembled = await preview();
  expect(assembled.stats).toMatchObject({ compactedMessagesCount: 6, memoryTokens: expect.any(Number) });
  expect(assembled.stats.memoryTokens).toBeGreaterThan(0);
  expect(assembled.messages.filter((entry) => entry.source === 'history').map(({ content }) => content)).toEqual(['A 5', 'A 6', 'Draft']);
  const b = add(chat.id, 'B', 7, root.id);
  expect((await ok(chat.id, '/memory')).memory).toBeNull();
  expect((await preview()).messages.some(({ content }) => content.includes('Summary only on A'))).toBe(false);
  expect((await ok(chat.id, '/branches/switch', 'POST', { targetMessageId: a[0].id })).memory.id).toBe(result.memory.id);
  await ok(chat.id, '', 'PATCH', { memory_config: { skip_compacted_history: false } });
  assembled = await preview();
  expect(assembled.stats.compactedMessagesCount).toBe(0);
  expect(assembled.messages.some(({ content, source }) => source === 'history' && content === 'Shared 0')).toBe(true);
  const preset = repos.presets.getDefault()!;
  repos.presets.update(preset.id, { prompt_blocks: preset.prompt_blocks.filter(({ identifier }) => identifier !== 'chat_memory') });
  assembled = await preview();
  const startingHistory = assembled.messages.findIndex(({ source }) => source === 'history');
  expect(assembled.messages[startingHistory - 1].source).toBe('chat_memory');
  repos.presets.update(preset.id, { prompt_blocks: preset.prompt_blocks.map((block) =>
    block.identifier === 'chat_memory' ? { ...block, enabled: false } : block) });
  expect((await preview()).stats.memoryTokens).toBe(0);
  await ok(chat.id, '/branches/switch', 'POST', { targetMessageId: b[0].id });
  await ok(chat.id, '/memory', 'DELETE');
  expect(repos.chats.memories.list(chat.id)).toHaveLength(1);
});

test('folds long input in bounded chunks using cleaned history and redacting split credentials', async () => {
  const { chat } = setup();
  const long = '头部-'.repeat(3) + '大量原文'.repeat(260) + '-尾部';
  add(chat.id, long, 8);
  const calls: PromptMessage[][] = [];
  upstream = async (_url, init) => {
    const payload = JSON.parse(String(init?.body));
    expect(payload.temperature).toBe(0.3);
    expect(payload.max_tokens).toBe(200);
    calls.push(payload.messages);
    return events('保留的核心事实 ' + key.slice(0, 7), key.slice(7));
  };
  const { memory } = await ok(chat.id, '/memory/compact', 'POST', { force: true, fromScratch: true });
  expect(calls.length).toBeGreaterThan(1);
  const wire = JSON.stringify(calls);
  expect(wire).not.toContain('historical-private-thought');
  expect(wire).not.toContain('hidden upstream thought');
  expect(wire).toContain('严禁删除');
  expect(wire).toContain('头部');
  expect(wire).toContain('尾部');
  expect(wire).toContain('[中段省略]');
  expect(wire).not.toContain(key);
  expect(calls[1][1].content).toContain('保留的核心事实 [redacted]');
  expect(memory.summary).toContain('[redacted]');
  expect(memory.summary).not.toContain(key);
  for (const request of calls) {
    expect(request.reduce((sum, item) => sum + tokenCounter.countMessage(item), 0)).toBeLessThanOrEqual(840);
  }
});

test('marks covered history stale, rebases manual edits, preserves history on failure and rolls back versions', async () => {
  const { chat } = setup();
  const nodes = add(chat.id, 'Turn', 8);
  const original = (await ok(chat.id, '/memory', 'PUT', { summary: 'v1' })).memory;
  const updated = (await ok(chat.id, '/memory', 'PUT', { summary: 'v2' })).memory;
  expect(updated.covered_until_message_id).toBe(original.covered_until_message_id);
  await ok(chat.id, '/messages/' + nodes[0].id, 'PATCH', { content: 'Corrected' });
  expect((await ok(chat.id, '/memory')).history.map(({ is_stale }: { is_stale: boolean }) => is_stale)).toEqual([true, true]);
  upstream = async () => new Response('private upstream error ' + key, { status: 401 });
  const fail = await call(chat.id, '/memory/compact', 'POST', { force: true, fromScratch: true });
  expect(fail.status).toBe(502);
  expect(await fail.text()).not.toContain(key);
  expect((await ok(chat.id, '/memory')).memory).toMatchObject({ id: updated.id, summary: 'v2', is_stale: true });
  expect((await ok(chat.id, '/memory/rollback', 'POST')).memory).toMatchObject({ id: original.id, summary: 'v1' });
  expect((await ok(chat.id, '/memory/rollback', 'POST')).memory).toBeNull();
  const bad = await call(chat.id, '', 'PATCH', { memory_config: { provider_id: 'missing' } });
  expect(bad.status).toBe(404);
});

test('duplicate summaries conflict, independent chat generation finishes, and abort keeps the old checkpoint', async () => {
  const { chat } = setup();
  add(chat.id, 'Turn', 8);
  const old = (await ok(chat.id, '/memory', 'PUT', { summary: 'Old version' })).memory;
  let begin!: () => void;
  const started = new Promise<void>((resolve) => { begin = resolve; });
  upstream = async (_url, init) => {
    if (JSON.parse(String(init?.body)).temperature !== 0.3) return events('ordinary reply');
    begin();
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  };
  const compact = call(chat.id, '/memory/compact', 'POST', { force: true, fromScratch: true });
  await started;
  expect((await ok(chat.id, '/memory')).compacting).toBe(true);
  const duplicate = await call(chat.id, '/memory/compact', 'POST', { force: true });
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toMatchObject({ error: { code: 'COMPACTION_ACTIVE' } });
  const generation = await call(chat.id, '/messages/stream', 'POST', { mode: 'send', content: 'Continue the story' });
  expect(await generation.text()).toContain('memoryHint');
  expect(await ok(chat.id, '/memory/abort', 'POST')).toMatchObject({ ok: true, aborted: true });
  expect(await (await compact).json()).toMatchObject({ error: { code: 'COMPACTION_ABORTED' } });
  expect((await ok(chat.id, '/memory')).memory.id).toBe(old.id);
});
