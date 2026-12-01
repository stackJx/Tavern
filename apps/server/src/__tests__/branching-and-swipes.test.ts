import type { ChatDetail, Message } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { chatTree } from '../core/chat-tree/index.js';
import type { Fetch } from '../core/providers/adapter.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let calls: number;
let fetcher: Fetch;

beforeEach(() => {
  db = openDatabase();
  migrate(db);
  seed(db);
  calls = 0;
  fetcher = async () => {
    const id = ++calls;
    const frame = JSON.stringify({ choices: [{ delta: { content: 'reply ' + id, reasoning_content: 'thought ' + id } }] });
    return new Response('data: ' + frame + '\n\ndata: [DONE]\n\n');
  };
  app = createApp(db, undefined, (...args) => fetcher(...args));
});
afterEach(() => db.close());

const request = (path: string, method = 'GET', body?: object) =>
  app.request('/api' + path, { method, body: body && JSON.stringify(body) });
async function successful(path: string, method = 'GET', body?: object) {
  const response = await request(path, method, body);
  expect(response.ok).toBe(true);
  return response.json();
}
async function setup() {
  const provider = await successful('/providers', 'POST', {
    type: 'openai_compatible', name: 'Mock', base_url: 'https://provider.test', default_model: 'fiction', models_meta: [],
  });
  const character = createRepositories(db).characters.list()[0];
  return successful('/chats', 'POST', { character_id: character.id, provider_id: provider.id }) as Promise<ChatDetail>;
}
const pathOf = (chat: ChatDetail) => '/chats/' + chat.id;
async function output(chat: ChatDetail, body: object): Promise<Message> {
  const response = await request(pathOf(chat) + '/messages/stream', 'POST', body);
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).toContain('event: done');
  return JSON.parse(text.split('event: done\n')[1].split('\n')[0].slice(6)).message;
}

test('adds three independent leaf swipes and edits only the selected version', async () => {
  const chat = await setup();
  const initial = await output(chat, { mode: 'send', content: 'Start' });
  for (let i = 0; i < 3; i++) {
    const swipe = await output(chat, { mode: 'regenerate', targetMessageId: initial.id });
    expect(swipe.id).toBe(initial.id);
  }
  const message = pathOf(chat) + '/messages/' + initial.id;
  const selected = await successful(message + '/swipe', 'PATCH', { index: 1 });
  expect(selected).toMatchObject({
    content: 'reply 2', active_swipe_index: 1, swipes: ['reply 1', 'reply 2', 'reply 3', 'reply 4'],
    metadata: {
      reasoning: 'thought 2',
      swipeMeta: {
        0: { reasoning: 'thought 1' }, 1: { reasoning: 'thought 2' },
        2: { reasoning: 'thought 3' }, 3: { reasoning: 'thought 4' },
      },
    },
  });
  const edited = await successful(message, 'PATCH', { content: 'Revised' });
  expect(edited.swipes).toEqual(['reply 1', 'Revised', 'reply 3', 'reply 4']);
  expect(edited.metadata.swipeMeta).toEqual(selected.metadata.swipeMeta);
  const dropped = await successful(message + '/swipes/0', 'DELETE');
  expect(dropped).toMatchObject({ content: 'Revised', active_swipe_index: 0, metadata: { reasoning: 'thought 2' } });
  expect((await request(message + '/swipe', 'PATCH', { index: -1 })).status).toBe(400);
  await successful(message + '/swipes/2', 'DELETE');
  await successful(message + '/swipes/1', 'DELETE');
  const refusal = await request(message + '/swipes/0', 'DELETE');
  expect(refusal.status).toBe(409);
  expect(await refusal.json()).toMatchObject({ error: { code: 'LAST_SWIPE' } });
});

test('failed empty swipe preserves the previous version and marks the new version', async () => {
  const chat = await setup();
  const initial = await output(chat, { mode: 'send', content: 'Start' });
  fetcher = async () => new Response('', { status: 502 });
  const failed = await request(pathOf(chat) + '/messages/stream', 'POST', { mode: 'regenerate' });
  expect(await failed.text()).toContain('event: error');
  expect(await successful(pathOf(chat))).toMatchObject({
    messages: [expect.any(Object), expect.any(Object), {
      id: initial.id, swipes: ['reply 1', ''], active_swipe_index: 1, metadata: {
        status: 'error', swipeMeta: { 0: { reasoning: 'thought 1' }, 1: { status: 'error' } },
      },
    }],
  });
});

test('branches non-leaf replies and switches without losing descendants; deletion is scoped to a subtree', async () => {
  const chat = await setup();
  const a = await output(chat, { mode: 'send', content: 'First' });
  const aLeaf = await output(chat, { mode: 'send', content: 'Later in A' });
  const b = await output(chat, { mode: 'regenerate', targetMessageId: a.id });
  expect(b).toMatchObject({ parent_id: a.parent_id, seq: a.seq });
  expect(b.id).not.toBe(a.id);
  const bLeaf = await output(chat, { mode: 'send', content: 'Later in B' });
  const path = pathOf(chat);
  const back = await successful(path + '/branches/switch', 'POST', { targetMessageId: a.id });
  expect(back).toMatchObject({ active_leaf_message_id: aLeaf.id, has_branches: true });
  expect(back.messages.find((node: Message) => node.id === a.id).branch.siblingIds).toEqual(expect.arrayContaining([a.id, b.id]));
  expect((await successful(path + '/branches/switch', 'POST', { targetMessageId: b.id })).active_leaf_message_id).toBe(bLeaf.id);
  await successful(path + '/branches/switch', 'POST', { targetMessageId: a.id });
  await successful(path + '/messages/' + a.id, 'DELETE');
  const remaining = await successful(path + '/tree');
  expect(remaining.active_leaf_message_id).toBe(bLeaf.id);
  expect(remaining.nodes.map((node: Message) => node.id)).toContain(b.id);
  expect(remaining.nodes.map((node: Message) => node.id)).not.toContain(aLeaf.id);
  expect(remaining.has_branches).toBe(false);
});

test('sends from an explicit parent including the root and clones a separate path with its checkpoint', async () => {
  const chat = await setup();
  const a = await output(chat, { mode: 'send', content: 'A' });
  const repos = createRepositories(db);
  repos.chats.memories.insert({
    chat_id: chat.id, covered_until_message_id: a.id, covered_message_count: 3, summary: 'A memory', source: 'manual',
    model: '', token_count: 3, saved_tokens: 0, is_stale: false,
  });
  const b = await output(chat, { mode: 'send', parentMessageId: null, content: 'Root B' });
  expect(b.seq).toBe(2);
  const path = pathOf(chat);
  const response = await request(path + '/branches/clone', 'POST', { untilMessageId: a.id, title: 'Copy' });
  expect(response.status).toBe(201);
  const copy = await response.json() as ChatDetail;
  expect(copy.id).not.toBe(chat.id);
  expect(copy.title).toBe('Copy');
  expect(copy.messages.map(({ content }) => content)).toEqual([chat.messages[0].content, 'A', a.content]);
  expect(copy.messages[1].parent_id).toBe(copy.messages[0].id);
  expect(copy.messages[2].id).not.toBe(a.id);
  expect(repos.chats.memories.list(copy.id)).toMatchObject([{ covered_until_message_id: copy.messages[2].id, summary: 'A memory' }]);
});

test('resolves a descendant using latest activity anywhere in each subtree; stops on malformed cycles', () => {
  const node = (id: string, parent_id: string | null, seq: number, updated_at: string): Message => ({
    id, parent_id, seq, updated_at, created_at: '2026-11-01', chat_id: 'chat', speaker_character_id: null, content: '', role: 'assistant',
    token_count: 4, swipes: [''], active_swipe_index: 0, metadata: {},
  });
  const nodes = [node('root', null, 1, '1'), node('a', 'root', 2, '9'), node('b', 'root', 2, '2'),
    node('a-end', 'a', 3, '3'), node('b-end', 'b', 3, '10Z')];
  nodes[4].updated_at = 'z';
  expect(chatTree(nodes, null).resolveDescendantLeaf('root')?.id).toBe('b-end');
  expect(chatTree([node('a', 'b', 1, '1'), node('b', 'a', 2, '2')], 'a').activePath).toHaveLength(2);
});
