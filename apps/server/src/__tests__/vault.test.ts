import { characterInputSchema, chatInputSchema } from '@tavern/shared';
import type { VaultEntry } from '@tavern/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApp } from '../app.js';
import { quoteMatch } from '../core/vault/search.js';
import { one, openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let repos: ReturnType<typeof createRepositories>;
let character: string;
let first: string;
let second: string;
let offline: boolean;
let calls: string[];
beforeEach(() => {
  db = openDatabase();
  migrate(db);
  seed(db);
  repos = createRepositories(db);
  character = repos.characters.insert(characterInputSchema.parse({ name: '巡钟人' })).id;
  first = repos.chats.insert(chatInputSchema.parse({ title: '第一章', character_id: character })).id;
  second = repos.chats.insert(chatInputSchema.parse({ title: '第二章', character_id: character })).id;
  offline = false;
  calls = [];
  app = createApp(db, undefined, async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith('/embeddings')) {
      calls.push(body.input);
      if (offline) throw new Error('Unavailable');
      const embedding = body.input.includes('钥匙') ? [3, 0] : [0, 5];
      return Response.json({ data: [{ embedding }] });
    }
    const extraction = body.messages?.[0]?.content.includes('提取值得跨章节');
    const content = extraction ? JSON.stringify({ entries: [{
      title: '银色怀表', content: '曾约定在雨夜交还。', kind: 'promise', keywords: ['怀表', '雨夜'], importance: 4,
    }] }) : '回忆压缩检查点';
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n');
  });
});
afterEach(() => db.close());

async function json(path: string, method = 'GET', body?: unknown) {
  const response = await app.request('/api' + path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}
const insert = (fields: Partial<VaultEntry>) => json('/vault', 'POST', {
  character_id: character, source_chat_id: first, title: '银色怀表', content: '雨夜的约定', keywords: ['怀表'], ...fields,
});
const recall = (id: string, text: string) => json('/chats/' + id + '/vault/test-recall', 'POST', { text });

test('recalls Chinese bigrams and trigrams safely, and keeps the index in sync with edits and deletes', async () => {
  const saved = await insert({});
  expect((await recall(second, '怀表')).matches).toMatchObject([{ entry: { id: saved.id }, reasons: ['keyword'] }]);
  expect((await recall(second, '银色怀表')).matches[0].reasons).toContain('trigram');
  expect((await recall(second, '“银色怀表” ("OR") *')).matches[0].entry.id).toBe(saved.id);
  expect(quoteMatch('OR"(')).toBe('"OR""("');
  await json('/vault/' + saved.id, 'PATCH', { title: '边境密函', content: '城墙下交接。', keywords: ['密函'] });
  expect((await recall(second, '怀表')).matches).toEqual([]);
  expect((await recall(second, '密函')).matches[0].entry.id).toBe(saved.id);
  await json('/vault/' + saved.id, 'DELETE');
  expect((await recall(second, '密函')).matches).toEqual([]);
  expect(calls).toEqual([]);
});

test('honors inheritance, chat visibility, pinned precedence and the complete prompt token budget', async () => {
  const pinned = await insert({ title: '黑曜戒指', content: '曾经遗落', pinned: true });
  await insert({ scope: 'chat', title: '隐秘怀表', content: '只属于第一章' });
  await insert({ title: '长回忆', content: '很长'.repeat(900), pinned: true });
  await json('/chats/' + second, 'PATCH', { vault_config: { max_recall_tokens: 100 } });
  const preview = await json('/chats/' + second + '/preview-prompt', 'POST', { draftUserMessage: '银色怀表' });
  expect(preview.stats.vaultTokens).toBeGreaterThan(0);
  expect(preview.stats.vaultTokens).toBeLessThanOrEqual(100);
  expect(preview.vaultRecall.find(({ skipped }: { skipped?: string }) => !skipped).entry.id).toBe(pinned.id);
  expect(preview.vaultRecall).toEqual(expect.arrayContaining([expect.objectContaining({ skipped: 'token_budget' })]));
  expect(preview.messages.find(({ source }: { source: string }) => source === 'memory_vault').content).not.toContain('只属于第一章');
  await json('/chats/' + second, 'PATCH', { vault_config: { inherit_character_vault: false } });
  expect((await recall(second, '怀表')).matches).toEqual([]);
  const local = await insert({ source_chat_id: second, scope: 'chat', title: '另一只怀表' });
  expect((await recall(second, '怀表')).matches.map(({ entry }: { entry: VaultEntry }) => entry.id)).toEqual([local.id]);
});

test('uses normalized mock embeddings and RRF, then degrades to lexical search on failure or disable', async () => {
  const secret = 'vault-embedding-secret';
  const settings = await json('/settings/embedding', 'PUT', {
    enabled: true, base_url: 'http://embedder.test/v1', api_key: secret, model: 'tiny',
  });
  expect(settings.has_api_key).toBe(true);
  expect(JSON.stringify(await json('/settings/embedding'))).not.toContain(secret);
  const exact = await insert({ title: '铜钥匙', keywords: ['钥匙'], content: '城门工具' });
  await insert({ title: '怀表', content: '旧日遗物', keywords: ['怀表'] });
  await vi.waitFor(() => expect(one(db, 'SELECT embedding_json FROM memory_vault WHERE id = ?', exact.id)?.embedding_json).toBe('[1,0]'));
  const fused = await recall(second, '铜钥匙');
  expect(fused.matches[0]).toMatchObject({ entry: { id: exact.id }, lexicalRank: 1, vectorRank: 1, score: 3 * 0.05 + 2 / 61 });
  offline = true;
  expect((await recall(second, '钥匙')).matches[0]).toMatchObject({ entry: { id: exact.id }, reasons: ['keyword'] });
  const before = calls.length;
  await json('/settings/embedding', 'PUT', { enabled: false });
  expect((await recall(second, '钥匙')).matches[0].entry.id).toBe(exact.id);
  expect(calls).toHaveLength(before);
});

test('extracts once per retained fact, including after a successful compaction checkpoint', async () => {
  await json('/providers', 'POST', { name: 'Mock', type: 'openai_compatible', base_url: 'https://provider.test', default_model: 'mock', models_meta: [] });
  await json('/chats/' + first, 'PATCH', { memory_config: { keep_recent_messages: 2 } });
  for (let index = 0; index < 6; index++) repos.chats.addMessage(first, index % 2 ? 'assistant' : 'user', '雨夜的怀表 ' + index);
  await json('/chats/' + first + '/memory/compact', 'POST', { force: true });
  await vi.waitFor(async () => expect(await json('/vault?characterId=' + character)).toHaveLength(1));
  await json('/chats/' + first + '/vault/extract', 'POST', {});
  const entries = await json('/vault?characterId=' + character);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ kind: 'promise', title: '银色怀表' });
});

test('indexes and recalls with a local OpenAI-compatible embedder without a key', async () => {
  await json('/settings/embedding', 'PUT', { enabled: true, base_url: 'http://ollama.test/v1', model: 'local' });
  const entry = await insert({ title: '铜钥匙' });
  await vi.waitFor(() => expect(one(db, 'SELECT embedding_json FROM memory_vault WHERE id = ?', entry.id)?.embedding_json).toBe('[1,0]'));
  expect((await recall(second, '钥匙')).matches[0]).toMatchObject({ entry: { id: entry.id }, vectorRank: 1 });
});
