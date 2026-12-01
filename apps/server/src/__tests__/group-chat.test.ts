import { characterInputSchema, groupConfigSchema, stateTemplates } from '@tavern/shared';
import type { ChatDetail, ChatParticipant, ChatSseEvents } from '@tavern/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { selectNextSpeaker } from '../core/group-chat/index.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';

let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let calls: { role: string; content: string }[][];
let reply: string;
beforeEach(() => {
  db = openDatabase();
  migrate(db);
  seed(db);
  calls = [];
  reply = 'Scene progresses.';
  app = createApp(db, undefined, async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)).messages);
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: reply } }] }) + '\n\ndata: [DONE]\n\n');
  });
});
afterEach(() => db.close());

const request = (path: string, method = 'GET', body?: unknown) =>
  app.request('/api' + path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
async function json(path: string, method?: string, body?: unknown) {
  const response = await request(path, method, body);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}
async function setup(names = ['艾莉', '艾莉娅', '旅人'], states = false) {
  const repos = createRepositories(db);
  const cards = names.map((name) => repos.characters.insert(characterInputSchema.parse({
    name, personality: name + '的个性', ...(states && { state_config: stateTemplates.romance }),
  })));
  await json('/providers', 'POST', {
    name: 'Mock', type: 'openai_compatible', base_url: 'https://provider.test/v1', default_model: 'fiction', models_meta: [],
  });
  const chat = await json('/chats', 'POST', { chat_mode: 'group', participant_ids: cards.map(({ id }) => id) }) as ChatDetail;
  return { path: '/chats/' + chat.id, chat, cards };
}
async function stream(path: string, body: unknown) {
  const response = await request(path + '/messages/stream', 'POST', body);
  expect(response.status, await response.clone().text()).toBe(200);
  const events = await response.text();
  expect(events).not.toContain('event: error');
  return [...events.matchAll(/event: (start|done)\ndata: ([^\n]+)/g)].map(([, event, data]) => ({ event, data: JSON.parse(data) }));
}
async function say(path: string, body: unknown) {
  const events = await stream(path, body);
  return events.filter(({ event }) => event === 'done').map(({ data }) => data as ChatSseEvents['done']);
}

test('mentions match complete names, muting preserves round-robin order, and weighted selection honors self-reply', async () => {
  const { chat } = await setup();
  const [a, b, c] = chat.participants as ChatParticipant[];
  const config = groupConfigSchema.parse({});
  const participants = [a, b, c];
  expect(selectNextSpeaker({ participants, config, previous: a.character_id, text: '@艾莉娅，请说。' }).character_id).toBe(b.character_id);
  expect(selectNextSpeaker({ participants, config, previous: c.character_id, text: '@艾莉娅的朋友' }).character_id).toBe(a.character_id);
  expect(selectNextSpeaker({ participants: [a, { ...b, muted: true }, c], previous: b.character_id, config }).character_id).toBe(c.character_id);
  const weighted = [{ ...a, talkativeness: 0 }, { ...b, talkativeness: 1 }, { ...c, talkativeness: 0 }];
  const random = { ...config, activation_strategy: 'random' as const };
  expect(selectNextSpeaker({ participants: weighted, config: random, random: () => 0 }).character_id).toBe(b.character_id);
  expect(selectNextSpeaker({ participants: weighted, config: random, random: () => 0.9, previous: b.character_id }).character_id).toBe(c.character_id);
  expect(() => selectNextSpeaker({ participants, config, explicit: 'outsider' })).toThrow('not an unmuted group member');
});

test('attributes group prompts, state, swipes, branches, cloning and summary input', async () => {
  const { path, cards: [a, b, c] } = await setup(undefined, true);
  await json(path + '/participants/' + c.id, 'PATCH', { muted: true });
  reply = 'Opening <tavern_state>{"ops":[{"op":"add","key":"affection","value":2}]}</tavern_state>';
  const events = await stream(path, { mode: 'send', content: '请说，@艾莉娅' });
  expect(events[0].data.speakerCharacterId).toBe(b.id);
  const first = events.at(-1)?.data;
  expect(first).toMatchObject({ message: { speaker_character_id: b.id }, state: { state: { affection: 2 } } });
  expect(calls[0].find(({ content }) => content.includes('【在场群成员档案】'))?.content).not.toContain('旅人');
  reply = 'Another <tavern_state>{"ops":[{"op":"add","key":"affection","value":4}]}</tavern_state>';
  const [second] = await say(path, { mode: 'group_next' });
  expect(second).toMatchObject({ message: { speaker_character_id: a.id }, state: { state: { affection: 4 } } });
  expect(calls[1]).toContainEqual({ role: 'assistant', content: '[艾莉娅]: Opening' });
  expect(calls[1].some(({ content }) => content.includes('【当前剧情状态】{"affection":0'))).toBe(true);
  const [swipe] = await say(path, { mode: 'regenerate', targetMessageId: second.message.id });
  expect(swipe.message).toMatchObject({ id: second.message.id, speaker_character_id: a.id, active_swipe_index: 1 });
  const [branch] = await say(path, { mode: 'regenerate', targetMessageId: first.message.id });
  expect(branch.message.speaker_character_id).toBe(b.id);
  expect(branch.message.id).not.toBe(first.message.id);
  const restored = await json(path + '/branches/switch', 'POST', { targetMessageId: first.message.id });
  expect(restored.state.state.affection).toBe(4);
  const clone = await json(path + '/branches/clone', 'POST', { untilMessageId: second.message.id });
  expect(clone.participants.map((member: ChatParticipant) => member.character_id)).toEqual([a.id, b.id, c.id]);
  expect(clone.messages.at(-1).speaker_character_id).toBe(a.id);
  const [third] = await say(path, { mode: 'group_next' });
  expect(third).toMatchObject({ message: { speaker_character_id: b.id }, state: { state: { affection: 6 } } });
  await json(path, 'PATCH', { memory_config: { keep_recent_messages: 2 } });
  reply = '[艾莉娅]: Opening the scene.';
  const compact = await json(path + '/memory/compact', 'POST', { force: true });
  expect(compact.memory.summary).toContain('[艾莉娅]');
  expect(calls.at(-1)?.[0].content).toContain('[角色名]:');
  expect(calls.at(-1)?.some(({ content }) => content.includes('[艾莉娅]: Opening'))).toBe(true);
});

test('handles manual scheduling, auto continuations and removal without losing historic attribution', async () => {
  const { path, cards: [a, b, c] } = await setup();
  await json(path, 'PATCH', { group_config: { auto_continue_count: 3 } });
  const round = await say(path, { mode: 'send', content: 'Round', speakerCharacterId: c.id });
  expect(round.map(({ message }) => message.speaker_character_id)).toEqual([c.id, a.id, b.id]);
  expect((await json(path)).messages.filter((message: { role: string }) => message.role === 'user')).toHaveLength(1);
  await json(path, 'PATCH', { group_config: { activation_strategy: 'manual' } });
  const manual = await request(path + '/messages/stream', 'POST', { mode: 'group_next' });
  expect(await manual.json()).toMatchObject({ error: { code: 'SPEAKER_REQUIRED' } });
  expect(await say(path, { mode: 'group_next', speakerCharacterId: a.id })).toHaveLength(1);
  const room = await json(path + '/participants/' + a.id, 'DELETE');
  expect(room.character_id).toBe(b.id);
  await json('/characters/' + a.id, 'DELETE');
  expect((await request(path + '/participants/' + b.id, 'DELETE')).status).toBe(409);
  await json(path + '/participants/' + b.id, 'PATCH', { muted: true });
  await json(path + '/participants/' + c.id, 'PATCH', { muted: true });
  const muted = await request(path + '/messages/stream', 'POST', { mode: 'group_next' });
  expect(await muted.json()).toMatchObject({ error: { code: 'NO_ACTIVE_SPEAKER' } });
  const preview = await json(path + '/preview-prompt', 'POST', {});
  expect(preview.messages.some(({ content }: { content: string }) => content.startsWith('[艾莉]: '))).toBe(true);
  const single = await json('/chats', 'POST', { character_id: b.id });
  const [one] = await say('/chats/' + single.id, { mode: 'send', content: 'Single chat' });
  expect(one.message.speaker_character_id).toBeNull();
  expect(calls.at(-1)?.some(({ content }) => content.includes('【在场群成员档案】'))).toBe(false);
});
