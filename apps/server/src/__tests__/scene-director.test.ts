import { beforeEach, afterEach, expect, test } from 'vitest';
import { SCENE_CUE_PRESETS } from '@tavern/shared';
import { createApp } from '../app.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { seed } from '../db/seed.js';
import { resolveSceneCue } from '../core/prompt/scene-cue.js';

let db: ReturnType<typeof openDatabase>, app: ReturnType<typeof createApp>;
let bodies: Record<string, unknown>[];
beforeEach(() => {
  db = openDatabase();
  migrate(db);
  seed(db);
  bodies = [];
  app = createApp(db, undefined, async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    const data = body.contents
      ? { candidates: [{ content: { parts: [{ text: '回应。' }] }, finishReason: 'STOP' }] }
      : body.max_tokens && !body.stream_options && body.system
        ? { type: 'message_stop' }
        : { choices: [{ delta: { content: '回应。' }, finish_reason: 'stop' }] };
    return new Response('data: ' + JSON.stringify(data) + '\n\n');
  });
});
afterEach(() => app.closeDatabase());
const post = (path: string, input: unknown) => app.request('/api' + path, { method: 'POST', body: JSON.stringify(input) });
async function create(path: string, input: unknown) {
  const response = await post(path, input);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}
async function room(type = 'openai_compatible', group = false) {
  await create('/providers', {
    name: 'Model',
    type,
    base_url: 'https://model.test',
    default_model: 'test',
    api_key: 'local-test-key',
  });
  const a = await create('/characters', { name: '艾琳', first_mes: '开场。' });
  const b = await create('/characters', { name: '旅人' });
  const book = await create('/lorebooks', { name: 'setting' });
  await create('/lorebooks/' + book.id + '/entries', {
    name: '港口',
    keys: ['旧码头'],
    content: '码头档案唯一标识',
    enabled: true,
  });
  return create('/chats', {
    character_id: a.id,
    active_lorebook_ids: [book.id],
    ...(group && {
      chat_mode: 'group',
      participant_ids: [a.id, b.id],
      group_config: { activation_strategy: 'round_robin', auto_continue_count: 2 },
    }),
  });
}
const cue = { type: 'time_skip', presetId: 'time_next_morning' };
const silent = { type: 'character_prompt', presetId: 'char_break_silence' };
async function play(id: string, input: unknown) {
  const response = await post('/chats/' + id + '/messages/stream', input);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  expect(text).not.toContain('event: error');
  return text
    .split('\n\n')
    .filter((s) => s.startsWith('event: start'))
    .map((s) => JSON.parse(s.split('data: ')[1]));
}
const detail = async (id: string) => (await app.request('/api/chats/' + id)).json();
test('resolves all 19 presets with category defaults and bounds custom metadata', () => {
  expect(SCENE_CUE_PRESETS).toHaveLength(19);
  for (const preset of SCENE_CUE_PRESETS) {
    const resolved = resolveSceneCue({ type: preset.type, presetId: preset.id }, { isPlayer: true });
    expect(resolved.recordInHistory).toBe(preset.type !== 'character_prompt');
    expect(resolved.directive).toContain(preset.label);
  }
});
test('persists a divider, streams it, branches in order and exports it', async () => {
  const chat = await room();
  const [first] = await play(chat.id, { mode: 'scene_cue', sceneCue: cue });
  const messages = (await detail(chat.id)).messages;
  expect(messages.slice(-2).map((m: { id: string }) => m.id)).toEqual([first.cueMessage.id, first.assistantMessageId]);
  const [branch] = await play(chat.id, {
    mode: 'send',
    content: '启程。',
    parentMessageId: messages[0].id,
    sceneCue: { type: 'scene_change', location: '旧码头', atmosphere: '细雨' },
  });
  expect(branch.strategy).toBe('branch');
  const timeline = (await detail(chat.id)).messages;
  expect(timeline.map((m: { id: string }) => m.id)).toEqual([
    messages[0].id,
    branch.cueMessage.id,
    branch.userMessageId,
    branch.assistantMessageId,
  ]);
  expect(JSON.stringify(bodies.at(-1))).toContain('码头档案唯一标识');
  for (const format of ['markdown', 'txt']) {
    const result = await app.request('/api/chats/' + chat.id + '/export?format=' + format);
    expect(await result.text()).toContain(
      format === 'txt' ? '--- ✦ 切场景 · 旧码头 · 细雨 ---' : '---\n\n*✦ 切场景 · 旧码头 · 细雨*\n\n---',
    );
  }
});
test('silent cues trigger lore without writing synthetic messages and reject solo targeting', async () => {
  const chat = await room();
  expect(
    (
      await post('/chats/' + chat.id + '/messages/stream', {
        mode: 'scene_cue',
        sceneCue: cue,
        speakerCharacterId: chat.character_id,
      })
    ).status,
  ).toBe(409);
  const [start] = await play(chat.id, { mode: 'scene_cue', sceneCue: { ...silent, text: '旧码头' } });
  expect(start.cueMessage).toBeUndefined();
  expect((await detail(chat.id)).messages).toHaveLength(2);
  const wire = JSON.stringify(bodies.at(-1));
  for (const text of ['码头档案唯一标识', '[导演指令触发]', '主动打破沉默']) expect(wire).toContain(text);
});
test.each(['anthropic', 'gemini'])(
  '%s preserves historical scene order and ends silent cues with a user turn',
  async (type) => {
    const chat = await room(type);
    await play(chat.id, { mode: 'scene_cue', sceneCue: cue });
    await play(chat.id, { mode: 'scene_cue', sceneCue: silent });
    const wire = bodies.at(-1)!;
    const turns = (wire.messages ?? wire.contents) as { role: string }[];
    expect(turns.at(-1)?.role).toBe('user');
    const text = JSON.stringify(turns);
    expect(text.indexOf('[场景转场]')).toBeGreaterThan(text.indexOf('开场。'));
    expect(text.indexOf('[导演指令触发]')).toBeGreaterThan(text.indexOf('[场景转场]'));
    expect(JSON.stringify(wire.system ?? wire.systemInstruction)).not.toContain('[场景转场]');
  },
);
test('targets the specified group speaker and uses the directive on the first turn only', async () => {
  const chat = await room('openai_compatible', true);
  const speaker = chat.participants[1].character_id;
  const starts = await play(chat.id, { mode: 'scene_cue', sceneCue: silent, speakerCharacterId: speaker });
  expect(starts).toHaveLength(2);
  expect(starts[0].speakerCharacterId).toBe(speaker);
  expect(JSON.stringify(bodies.at(-2))).toContain('回应角色：旅人');
  expect(JSON.stringify(bodies.at(-1))).not.toContain('仅本轮生效的导演指令');
});
