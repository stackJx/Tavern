import { characterStateConfigSchema, stateTemplates, stripStateBlock } from '@tavern/shared';
import type { ChatDetail, ChatSseEvents } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { initialState, settleState } from '../core/state/index.js';
import { all, openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

const block = (ops: unknown[]) => '<tavern_state>' + JSON.stringify({ ops }) + '</tavern_state>';
const op = (operation: string, value: number) => ({ op: operation, key: 'affection', value });

test('settles the final fenced block, constraining the total turn delta and absolute bounds', () => {
  const config = stateTemplates.romance;
  const base = initialState(config, { affection: 96 });
  const content = [block([op('set', 0)]), '```json', block([op('add', 6), op('sub', 30), op('sub', 40)]), '```'].join('\n');
  expect(settleState(config, base, content)).toMatchObject({ state: { affection: 86 }, delta: { affection: -10 }, errors: [] });
  expect(settleState(config, base, block([op('set', 1e300)]))).toMatchObject({ state: { affection: 100 }, delta: { affection: 4 } });
  expect(settleState(config, base, '<tavern_state>invalid</tavern_state>')).toEqual({
    state: base, delta: {}, errors: ['回复中的状态更新 JSON 无效'],
  });
});

test('validates enum, boolean and list operations and leaves invalid fields unchanged', () => {
  const config = characterStateConfigSchema.parse({ fields: [
    { key: 'status', label: 'Status', type: 'enum', options: ['ready'], default_value: 'ready' },
    { key: 'flag', label: 'Flag', type: 'boolean', default_value: false },
    { key: 'loot', label: 'Loot', type: 'list', default_value: ['map'] },
  ] });
  const result = settleState(config, initialState(config), block([
    { op: 'set', key: 'status', value: 'other' }, { op: 'set', key: 'flag', value: 'true' },
    { op: 'push', key: 'loot', value: 'coin' }, { op: 'push', key: 'loot', value: 'coin' },
    { op: 'remove', key: 'loot', value: 'map' }, { op: 'set', key: 'loot', value: ['invalid'] },
    { op: 'set', key: '__proto__', value: 'ignore' }, { op: 'set', key: 'flag', value: true },
  ]));
  expect(result.state).toEqual({ status: 'ready', flag: true, loot: ['coin'] });
  expect(result.delta).toEqual({ flag: { from: false, to: true }, loot: { from: ['map'], to: ['coin'] } });
  expect(result.errors).toHaveLength(4);
});

let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let reply: string;
let sent: { content: string }[];

beforeEach(() => {
  db = openDatabase();
  migrate(db);
  seed(db);
  app = createApp(db, undefined, async (_url, init) => {
    sent = JSON.parse(String(init?.body)).messages;
    const event = JSON.stringify({ choices: [{ delta: { content: reply } }] });
    return new Response('data: ' + event + '\n\ndata: [DONE]\n\n');
  });
});
afterEach(() => db.close());

const request = (path: string, method = 'GET', body?: unknown) => app.request('/api' + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
});
async function json<T>(path: string, method?: string, body?: unknown): Promise<T> {
  const response = await request(path, method, body);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json() as Promise<T>;
}
async function setup(state = true) {
  const { id } = await json<{ id: string }>('/providers', 'POST', {
    type: 'openai_compatible', name: 'Mock', base_url: 'http://provider.test', default_model: 'fiction',
  });
  const character = createRepositories(db).characters.list()[0];
  if (state) await json('/characters/' + character.id, 'PATCH', { state_config: stateTemplates.romance });
  const chat = await json<ChatDetail>('/chats', 'POST', { character_id: character.id, provider_id: id });
  return '/chats/' + chat.id;
}
async function generate(path: string, content: string, input: object = { mode: 'send', content: 'Go' }) {
  reply = content;
  const response = await request(path + '/messages/stream', 'POST', input);
  const events = await response.text();
  expect(events).toContain('event: done');
  return JSON.parse(events.split('event: done\ndata: ')[1].split('\n')[0]) as ChatSseEvents['done'];
}

test('injects state, recalculates regeneration and continuation from ancestors, then reindexes swipe snapshots', async () => {
  const path = await setup();
  const a = await generate(path, 'A\n' + block([op('add', 3)]));
  expect(a.state).toMatchObject({ swipe_index: 0, state: { affection: 3 }, delta: { affection: 3 } });
  expect(sent.some(({ content }) => content.includes('【当前剧情状态】{"affection":0'))).toBe(true);
  const b = await generate(path, 'B\n' + block([op('add', 5)]), { mode: 'regenerate' });
  expect(b.state).toMatchObject({ message_id: a.message.id, swipe_index: 1, state: { affection: 5 } });
  expect(sent.some(({ content }) => content.includes('【当前剧情状态】{"affection":0'))).toBe(true);
  const c = await generate(path, '\nC\n' + block([op('add', 7)]), { mode: 'continue' });
  expect(c.state).toMatchObject({ swipe_index: 1, state: { affection: 7 } });
  const msg = path + '/messages/' + a.message.id;
  expect(await json(msg + '/swipe', 'PATCH', { index: 0 })).toMatchObject({ state: { state: { affection: 3 } } });
  expect(await json(path)).toMatchObject({ state: { state: { affection: 3 } } });
  await json(msg + '/swipes/0', 'DELETE');
  expect(await json(path)).toMatchObject({ state: { swipe_index: 0, state: { affection: 7 } } });
  const rows = all(db, 'SELECT swipe_index FROM message_states WHERE message_id = ?', a.message.id);
  expect(rows).toEqual([{ swipe_index: 0 }]);
});

test('isolates branch state and delta history, copies snapshots on clone and cascades only the deleted subtree', async () => {
  const path = await setup();
  const a = await generate(path, block([op('add', 2)]));
  const aEnd = await generate(path, block([op('add', 5)]));
  const b = await generate(path, block([op('add', 4)]), { mode: 'regenerate', targetMessageId: a.message.id });
  expect(b.state?.state.affection).toBe(4);
  const invalid = await generate(path, '<tavern_state>invalid</tavern_state>');
  expect(invalid.state).toMatchObject({ state: { affection: 4 }, errors: [expect.any(String)] });
  const switched = await json(path + '/branches/switch', 'POST', { targetMessageId: a.message.id });
  expect(switched).toMatchObject({ state: { message_id: aEnd.message.id, state: { affection: 7 } } });
  const copy = await json<ChatDetail>(path + '/branches/clone', 'POST', { untilMessageId: aEnd.message.id });
  expect(copy.state).toMatchObject({ chat_id: copy.id, message_id: copy.messages.at(-1)?.id, state: { affection: 7 } });
  expect(await json(path + '/state')).toMatchObject({
    historyDelta: [
      { source: 'initial' }, { message_id: a.message.id, delta: { affection: 2 } },
      { message_id: aEnd.message.id, delta: { affection: 5 } },
    ],
  });
  await json(path + '/messages/' + a.message.id, 'DELETE');
  expect(await json(path)).toMatchObject({ state: { message_id: invalid.message.id, state: { affection: 4 } } });
  expect(all(db, 'SELECT * FROM message_states WHERE message_id IN (?, ?)', a.message.id, aEnd.message.id)).toHaveLength(0);
});

test('supports manual state and reset, honors the override and skips disabled roles entirely', async () => {
  const plain = await setup(false);
  await json(plain, 'PATCH', { state_enabled: true });
  expect((await generate(plain, block([op('add', 5)]))).state).toBeUndefined();
  expect(sent.some(({ content }) => content.includes('【当前剧情状态】'))).toBe(false);
  const path = await setup();
  const detail = await json<ChatDetail>(path);
  await json('/characters/' + detail.character_id, 'PATCH', { post_history_instructions: 'Always stay in character.' });
  const preview = await json<{ messages: { source: string }[] }>(path + '/preview-prompt', 'POST', {});
  const stateIndex = preview.messages.findIndex(({ source }) => source === 'state_context');
  expect(stateIndex).toBeGreaterThan(-1);
  expect(preview.messages[stateIndex + 1].source).toBe('post_history');
  const generated = await generate(path, block([op('add', 2)]));
  const msg = path + '/messages/' + generated.message.id + '/state';
  expect((await request(msg, 'PUT', { swipe_index: 4, state: { affection: 12 } })).status).toBe(400);
  expect((await request(msg, 'PUT', { state: { affection: '12' } })).status).toBe(400);
  expect(await json(msg, 'PUT', { state: { affection: 900 } })).toMatchObject({ state: { affection: 100 }, source: 'manual' });
  expect(await json(path + '/state/reset', 'POST')).toMatchObject({ state: { affection: 0 }, source: 'manual' });
  await json(path, 'PATCH', { state_enabled: false });
  expect(await json(path + '/state')).toMatchObject({ enabled: false, state: null, historyDelta: [] });
  const paused = await json<{ messages: { source: string; content: string }[] }>(path + '/preview-prompt', 'POST', {});
  expect(paused.messages.every(({ source, content }) => source !== 'state_context' && !content.includes('<tavern_state>'))).toBe(true);
  expect((await json<ChatDetail>(path)).messages.at(-1)?.content).toContain('<tavern_state>');
});

test('hides complete and incomplete state tags without changing ordinary narrative', () => {
  const tag = '<tavern_state>';
  for (let end = 1; end <= tag.length; end++) {
    expect(stripStateBlock('小说正文\n' + tag.slice(0, end))).toBe('小说正文');
  }
  expect(stripStateBlock('正文\n```json\n' + block([op('add', 1)]) + '\n```\n下一段')).toBe('正文\n\n下一段');
  expect(stripStateBlock('正文\n<tavern_state>{"ops":[</tavern_sta')).toBe('正文');
  expect(stripStateBlock('常规 <em>标签</em> 和 <其他符号')).toBe('常规 <em>标签</em> 和 <其他符号');
});
