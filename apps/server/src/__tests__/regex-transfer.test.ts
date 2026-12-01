import { chatInputSchema, runRegexBatch } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { parseSillyTavernChat } from '../core/chat-transfer/index.js';
import { normalizeRegex } from '../core/regex/normalize.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

let db: ReturnType<typeof openDatabase>;
let repos: ReturnType<typeof createRepositories>;
let app: ReturnType<typeof createApp>;
let dir: string;

beforeEach(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  dir = await mkdtemp(join(tmpdir(), 'tavern-regex-'));
  db = openDatabase();
  migrate(db);
  seed(db);
  repos = createRepositories(db);
  app = createApp(db, dir);
});
afterEach(async () => {
  db.close();
  const { rm } = await import('node:fs/promises');
  await rm(dir, { recursive: true, force: true });
});

const json = (path: string, body?: object, method = body ? 'POST' : 'GET') =>
  app.request('/api' + path, { method, body: body && JSON.stringify(body) });
const scoped = { scope: 'global' as const, character_id: null };

test('ST formats, capture substitutions, trim macros, direction, role and depth', () => {
  const [rule, display] = normalizeRegex([
    { scriptName: 'Prompt', findRegex: '/\\[(.*?)\\]/g', replaceString: '{{match}}:$1', trimStrings: ['[', ']'],
      placement: [1], promptOnly: true, minDepth: 1, maxDepth: 2 },
    { scriptName: 'Display', findRegex: 'x', replaceString: 'y' },
  ], scoped);
  const samples = [
    { content: '[hi] x', role: 'user' as const, depth: 2 }, { content: '[hi] x', role: 'user' as const, depth: 0 },
    { content: '[hi] x', role: 'assistant' as const, depth: 2 },
  ];
  expect(runRegexBatch({ samples, rules: [rule, display], mode: 'prompt' }).contents).toEqual(['hi:hi x', '[hi] x', '[hi] x']);
  expect(runRegexBatch({ samples, rules: [rule, display], mode: 'display' }).contents).toEqual(['[hi] x', '[hi] x', '[hi] y']);
});

test('worker test route warns for invalid, zero-length and oversized inputs without discarding text', async () => {
  for (const [sample, find_regex, warning] of [
    ['abc', '/[/', /无效/], ['abc', '/^/g', /零长度/], ['a'.repeat(200_001), 'a', /200,000/],
  ] as const) {
    const response = await json('/regex/test', { sample, find_regex });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: sample, warnings: [expect.stringMatching(warning)], durationMs: expect.any(Number) });
  }
});

test('CRUD and embedded character import scope rules; prompt cleaning leaves original content and display-only text intact', async () => {
  const form = new FormData();
  form.append('file', new Blob([JSON.stringify({ spec: 'chara_card_v2', data: {
    name: 'Regex Card', extensions: { regex_scripts: [{ scriptName: 'Embedded', findRegex: 'DISPLAY', replaceString: '' }] },
  } })]), 'role.json');
  const imported = await app.request('/api/characters/import', { method: 'POST', body: form });
  expect(imported.status).toBe(201);
  const character = await imported.json();
  expect(await (await json('/regex?scope=character&characterId=' + character.id)).json()).toMatchObject([{ name: 'Embedded' }]);
  const promptRule = await (await json('/regex/import', { scripts: {
    scriptName: 'Prompt', findRegex: '/RAW/g', replaceString: 'CLEAN', placement: [1], promptOnly: true,
  } })).json();
  expect(promptRule[0]).toMatchObject({ apply_to_display: false, apply_to_prompt: true });
  const chat = repos.chats.insert(chatInputSchema.parse({ title: 'Raw', character_id: character.id }));
  const source = repos.chats.addMessage(chat.id, 'user', 'RAW DISPLAY');
  const preview = await (await json('/chats/' + chat.id + '/preview-prompt', {})).json();
  expect(preview.messages).toContainEqual(expect.objectContaining({ content: 'CLEAN DISPLAY', source: 'history' }));
  const detail = await (await json('/chats/' + chat.id)).json();
  expect(detail.messages[0].content).toBe('RAW DISPLAY');
  expect(detail.regex_scripts.map(({ name }: { name: string }) => name)).toEqual(['Embedded']);
  expect(repos.chats.getMessage(chat.id, source.id)?.content).toBe('RAW DISPLAY');
  expect((await json('/regex/' + promptRule[0].id, { enabled: false }, 'PATCH')).status).toBe(200);
  expect(await (await json('/regex/export?scope=global')).json()).toMatchObject([{ scriptName: 'Prompt', disabled: true, promptOnly: true }]);
  expect((await json('/regex/' + promptRule[0].id, undefined, 'DELETE')).status).toBe(200);
});

test('ST import preserves Swipe order, dates, roles, and linkage; JSON omits reasoning across the whole tree', async () => {
  const character = repos.characters.list()[0];
  const data = [
    { character_name: 'Legacy', chat_metadata: { title: 'Imported' } },
    { is_user: true, name: '旅人', mes: '你好', send_date: '2024-02-01T12:10:00Z' },
    { is_user: false, name: '向导', mes: 'variant', swipes: ['original', 'variant'], swipe_id: 77 },
    { is_system: true, mes: 'setting' },
  ].map((item) => JSON.stringify(item)).join('\r\n');
  const form = new FormData();
  form.append('file', new Blob([data]), 'legacy.jsonl');
  form.append('character_id', character.id);
  const response = await app.request('/api/chats/import', { method: 'POST', body: form });
  expect(response.status).toBe(201);
  const chat = await response.json();
  const [first, second, third] = chat.messages;
  expect(chat).toMatchObject({ title: 'Imported', active_leaf_message_id: third.id });
  expect(first).toMatchObject({ created_at: '2024-02-01T12:10:00.000Z', role: 'user', parent_id: null });
  expect(second).toMatchObject({ swipes: ['original', 'variant'], active_swipe_index: 1, parent_id: first.id });
  expect(third).toMatchObject({ role: 'system', parent_id: second.id });
  const sibling = repos.chats.addMessage(chat.id, 'assistant', 'Other branch', {
    reasoning: 'PRIVATE', swipeMeta: { 0: { reasoning: 'ALSO_PRIVATE', model: 'mock' } },
  }, first.id);
  for (const format of ['markdown', 'txt', 'json']) {
    const res = await json('/chats/' + chat.id + '/export?format=' + format);
    expect(res.headers.get('content-disposition')).toContain('attachment');
    const output = await res.text();
    expect(output).toContain('Other branch');
    expect(output).not.toContain('PRIVATE');
    if (format === 'json') {
      expect(JSON.parse(output)).toMatchObject({ activePath: [first.id, sibling.id], messages: expect.arrayContaining([{ ...second }]) });
    } else expect(output).not.toContain('variant');
  }
  expect(() => parseSillyTavernChat('{"character_name":"x"}\n{bad}')).toThrow('line 2');
});
