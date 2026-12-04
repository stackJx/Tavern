import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApp } from '../app.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { readEnv } from '../env.js';
import * as creator from '../core/ai-assist/co-creator.js';

const secret = 'fixture-creator-credential';
const base = '/ai-assist/sessions';
const draft = { name: 'Keeper', description: 'Guide of the city', personality: 'Curious', scenario: 'City', first_mes: 'Welcome' };
const entry = { name: 'Canal', keys: ['canal'], content: 'A narrow waterway', position: 'top' };
let app: ReturnType<typeof createApp>;
let dir: string;
let upstream: { messages: { role: string; content: string }[]; temperature: number }[];
let reply: (signal?: AbortSignal | null) => Response;

const encode = new TextEncoder();
const frame = (delta: object) => 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n';
const sse = (...chunks: string[]) => new Response(chunks.map((content) => frame({ content })).join('') + 'data: [DONE]\n\n');
const patch = (body: unknown) => '<tavern_draft>' + JSON.stringify(body) + '</tavern_draft>';
const request = (path: string, method = 'GET', body?: unknown, cookie?: string) =>
  app.request('/api' + path, { method, headers: cookie ? { Cookie: cookie } : undefined,
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body) });
const json = async (path: string, method = 'GET', body?: unknown, cookie?: string) => {
  const response = await request(path, method, body, cookie);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
};
const turn = async (id: string, content: string, fields = {}) => {
  const response = await request(base + '/' + id + '/turn/stream', 'POST', { content, ...fields });
  expect(response.headers.get('X-Accel-Buffering')).toBe('no');
  const raw = await response.text();
  const events = [...raw.matchAll(/event: (.*)\ndata: (.*)\n/g)].map(([, event, data]) => ({ event, data: JSON.parse(data) }));
  expect(raw).not.toContain(secret);
  expect(events[0].event).toBe('start');
  expect(events.at(-1)?.event).toBe('done');
  expect(events.filter(({ event }) => event === 'delta').map(({ data }) => data.text).join('')).not.toContain('<tavern_d');
  return events;
};
function init(mode: 'local' | 'cloud' = 'local') {
  const db = openDatabase(join(dir, 'tavern.db'));
  migrate(db);
  app = createApp(db, dir, async (_url, init) => {
    upstream.push(JSON.parse(String(init?.body)));
    return reply(init?.signal);
  }, undefined, readEnv({ TAVERN_MODE: mode }));
}
async function addProvider() {
  await json('/providers', 'POST', { name: 'Mock', type: 'openai_compatible', base_url: 'https://fixture.test',
    api_key: secret, default_model: 'mock' });
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tavern-creator-'));
  upstream = [];
  reply = () => sse('Talking about the idea first.');
  init();
});
afterEach(() => {
  app.closeDatabase();
  rmSync(dir, { recursive: true, force: true });
});

test('streams discussion and a split draft, merges lore ops and protects locks and manual edits', async () => {
  await addProvider();
  const session = await json(base, 'POST', { kind: 'character' });
  const path = base + '/' + session.id;
  const discussion = await turn(session.id, 'Discuss the idea');
  expect(discussion.some(({ event }) => event === 'draft')).toBe(false);
  expect(discussion.at(-1)?.data.turn.content).toBe('Talking about the idea first.');
  reply = () => sse('Draft ready. ' + secret.slice(0, 10), secret.slice(10) + '\n<tav', 'ern_d', 'raft>'
    + JSON.stringify({ patch: draft, lore_ops: [{ op: 'add', entry }] }) + '</tavern_draft>');
  const first = await turn(session.id, 'Write a draft');
  expect(first.some(({ event }) => event === 'draft_updating')).toBe(true);
  const delta = first.filter(({ event }) => event === 'delta').map(({ data }) => data.text).join('');
  expect(delta).toBe('Draft ready. [redacted]\n');
  const version = first.at(-1)?.data.turn.id;
  const original = first.at(-1)?.data.session.current_draft;
  const id = original.lore_entries[0].id;
  const latest = { ...original, description: 'Manually revised' };
  reply = () => sse('I have expanded the city.', patch({
    patch: { scenario: 'A city of waterways', first_mes: 'Overwrite' },
    lore_ops: [{ op: 'update', id, entry: { content: 'Ancient canal' } }, { op: 'add', entry: { ...entry, name: 'Harbor' } }],
  }));
  const second = await turn(session.id, 'Expand the city', { current_draft: latest, locked_fields: ['first_mes'] });
  expect(upstream[2].messages[0].content).toContain('Manually revised');
  expect(upstream[2].messages[0].content).toContain('["first_mes"]');
  expect(upstream[2].messages.slice(1).map(({ role }) => role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
  const updated = second.find(({ event }) => event === 'draft')?.data;
  expect(updated.changedFields).toEqual(['scenario', 'lore_entries']);
  expect(updated.draft).toMatchObject({
    description: 'Manually revised', first_mes: 'Welcome', scenario: 'A city of waterways',
    lore_entries: [{ id, content: 'Ancient canal', position: 'top' }, { name: 'Harbor' }],
  });
  reply = () => sse('Now remove that.', patch({ lore_ops: [{ op: 'remove', id }] }));
  const third = await turn(session.id, 'Remove the canal');
  expect(third.at(-1)?.data.session.current_draft.lore_entries).toMatchObject([{ name: 'Harbor' }]);
  expect((await json(path + '/revert', 'POST', { turnId: version })).current_draft).toEqual(original);
  expect((await json(path)).turns).toHaveLength(8);
  const applied = await json(path + '/apply', 'POST');
  expect(applied.character).toMatchObject(draft);
  expect((await json('/lorebooks/' + applied.character.embedded_lorebook_id)).entries).toMatchObject([entry]);
  expect((await json(base + '?kind=lorebook'))).toEqual([]);
  const seeded = await json(base, 'POST', { kind: 'character', seed_character_id: applied.character.id });
  expect(seeded.current_draft.lore_entries[0].id).toBe(id);
  await json(base + '/' + seeded.id, 'PATCH', { current_draft: { ...seeded.current_draft, scenario: 'Mountain' } });
  expect((await json(base + '/' + seeded.id + '/apply', 'POST')).character).toMatchObject({ id: applied.character.id, scenario: 'Mountain' });
  expect((await json('/lorebooks/' + applied.character.embedded_lorebook_id)).entries).toHaveLength(1);
});

test('repairs only the invalid block once and preserves natural dialogue and draft when repair fails', async () => {
  await addProvider();
  const session = await json(base, 'POST', { kind: 'character' });
  const unavailable = await request(base + '/' + session.id + '/apply', 'POST');
  expect(await unavailable.json()).toMatchObject({ error: { code: 'DRAFT_INCOMPLETE' } });
  reply = () => upstream.length % 2 === 1 ? sse('My suggestion. <tavern_draft>{bad</tavern_draft>')
    : sse(' ```json\n' + JSON.stringify({ patch: { name: 'Fixed' } }) + '\n``` ');
  const fixed = await turn(session.id, 'Help');
  expect(fixed.at(-1)?.data.session.current_draft.name).toBe('Fixed');
  expect(upstream[1].temperature).toBe(0.15);
  expect(upstream[1].messages.at(-1)?.content).toBe('{bad');
  reply = () => sse('This remains in the history. <tavern_draft>[]</tavern_draft>');
  const failed = await turn(session.id, 'Try again');
  expect(upstream).toHaveLength(4);
  expect(failed.find(({ event }) => event === 'draft')?.data.warning).toContain('保留原草案');
  expect(failed.at(-1)?.data).toMatchObject({
    session: { current_draft: { name: 'Fixed' } }, turn: { content: 'This remains in the history. ', draft_snapshot: null },
  });
  reply = () => new Response(frame({ reasoning_content: secret.slice(0, 8) }) + frame({ reasoning_content: secret.slice(8) })
    + frame({ content: 'Short. <tavern_d' }) + 'data: [DONE]\n\n');
  const tail = await turn(session.id, 'Heavy split');
  expect(tail.find(({ event }) => event === 'reasoning')?.data.text).toContain('[redacted]');
  expect(tail.at(-1)?.data.turn.content).toBe('Short. ');
});

test('aborts a busy turn without overwriting its draft and prevents backup restore while streaming', async () => {
  await addProvider();
  const { id } = await json(base, 'POST', { kind: 'character' });
  const path = base + '/' + id;
  const backup = await request('/backup/export');
  const bytes = await backup.arrayBuffer();
  let signal: AbortSignal | null | undefined;
  reply = (active) => {
    signal = active;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encode.encode(frame({ content: 'A long enough piece of useful natural prose. <tavern_d' })));
        active?.addEventListener('abort', () => controller.close(), { once: true });
      },
    }));
  };
  const streaming = await request(path + '/turn/stream', 'POST', { content: 'Slow', current_draft: draft });
  const reader = streaming.body!.getReader();
  let raw = '';
  while (!raw.includes('event: delta')) raw += new TextDecoder().decode((await reader.read()).value);
  expect(await json(path + '/generation')).toEqual({ active: true, cancelling: false });
  expect((await json(path)).generation_active).toBe(true);
  for (const [suffix, method, body] of [['', 'PATCH', { title: 'No' }], ['', 'DELETE'], ['/apply', 'POST'],
    ['/revert', 'POST', { turnId: 'fake' }], ['/turn/stream', 'POST', { content: 'No' }]] as const) {
    const blocked = await request(path + suffix, method, body);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: { code: 'CREATOR_STREAM_ACTIVE' } });
  }
  const form = new FormData();
  form.append('file', new Blob([bytes]), 'backup.zip');
  const restoring = await request('/backup/restore', 'POST', form);
  expect(await restoring.json()).toMatchObject({ error: { code: 'RESTORE_BUSY' } });
  await json(path + '/abort', 'POST');
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    raw += new TextDecoder().decode(value);
  }
  expect(signal?.aborted).toBe(true);
  expect(raw).not.toContain('<tavern');
  expect((await json(path)).turns[1]).toMatchObject({ content: 'A long enough piece of useful natural prose. ', draft_snapshot: null });
  expect((await json(path)).current_draft).toMatchObject(draft);
  expect(await json(path + '/generation')).toEqual({ active: false, cancelling: false });
  expect((await json(path)).generation_active).toBe(false);
  expect((await request(base + '/missing/generation')).status).toBe(404);
});

test('cancels upstream and releases the creator slot when the response reader disconnects', async () => {
  await addProvider();
  const { id } = await json(base, 'POST', { kind: 'character' });
  const path = base + '/' + id;
  let upstreamSignal: AbortSignal | null | undefined;
  reply = (signal) => {
    upstreamSignal = signal;
    return new Response(new ReadableStream({
      start(controller) {
        if (signal?.aborted) controller.close();
        else signal?.addEventListener('abort', () => controller.close(), { once: true });
      },
    }));
  };
  const response = await request(path + '/turn/stream', 'POST', { content: 'Disconnect' });
  const reader = response.body!.getReader();
  await reader.read();
  await reader.cancel();
  await vi.waitFor(async () => {
    expect(upstreamSignal?.aborted).toBe(true);
    expect(await json(path + '/generation')).toEqual({ active: false, cancelling: false });
  });
});

test.each(['stop', 'disconnect'] as const)('bounds noncooperative creator %s and preserves partial prose without applying late patches', async (mode) => {
  await addProvider();
  const { id } = await json(base, 'POST', { kind: 'character' });
  const path = base + '/' + id;
  vi.useFakeTimers();
  const late = Promise.withResolvers<Awaited<ReturnType<typeof creator.coCreate>>>();
  // Model an adapter/generation task that completely ignores cancellation.
  const generation = vi.spyOn(creator, 'coCreate').mockImplementation(async ({ emit }) => {
    await emit('delta', { text: 'Keep this natural discussion. ' });
    await emit('draft_updating', { active: true });
    return late.promise;
  });
  try {
    const response = await request(path + '/turn/stream', 'POST', { content: 'Cancel this turn' });
    const reader = response.body!.getReader();
    let raw = '';
    while (!raw.includes('event: draft_updating')) raw += new TextDecoder().decode((await reader.read()).value);
    const tail = mode === 'stop' ? (async () => {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        raw += new TextDecoder().decode(chunk.value);
      }
    })() : reader.cancel();
    if (mode === 'stop') await json(path + '/abort', 'POST');
    else await tail;
    expect(await json(path + '/generation')).toEqual({ active: true, cancelling: true });
    await vi.advanceTimersByTimeAsync(499);
    expect((await json(path + '/generation')).active).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await tail;
    expect(await json(path + '/generation')).toEqual({ active: false, cancelling: false });
    const detail = await json(path);
    expect(detail.current_draft.name).toBe('');
    expect(detail.turns).toHaveLength(2);
    expect(detail.turns[1]).toMatchObject({ content: 'Keep this natural discussion. ', changed_fields: [], draft_snapshot: null });
    expect(raw).not.toContain('AI_ASSIST_UPSTREAM');
    expect(raw).not.toContain('AI_ASSIST_TIMEOUT');
    if (mode === 'stop') expect(raw).toContain('event: done');
    else expect(raw).not.toContain('event: done');
    late.resolve({ content: 'Keep this natural discussion. ', patch: { patch: { name: 'Must not apply' } }, warning: undefined });
    await vi.advanceTimersByTimeAsync(0);
    expect((await json(path)).turns).toHaveLength(2);
    expect((await json(path)).current_draft.name).toBe('');
  } finally { generation.mockRestore(); vi.useRealTimers(); }
});

test('reports deadline expiry explicitly and releases the creator slot', async () => {
  await addProvider();
  const { id } = await json(base, 'POST', { kind: 'character' });
  const path = base + '/' + id;
  vi.useFakeTimers();
  reply = (signal) => new Response(new ReadableStream({
    start(controller) {
      if (signal?.aborted) controller.error(signal.reason);
      else signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    },
  }));
  try {
    const response = await request(path + '/turn/stream', 'POST', { content: 'Slow draft' });
    const body = response.text();
    await vi.advanceTimersByTimeAsync(120_000);
    const raw = await body;
    expect(raw).toContain('AI_ASSIST_TIMEOUT');
    expect(raw).toContain('120 秒');
    expect(await json(path + '/generation')).toEqual({ active: false, cancelling: false });
    expect((await json(path)).turns).toHaveLength(0);
  } finally { vi.useRealTimers(); }
});

test('does not report a timed-out repair as a successful completed turn', async () => {
  await addProvider();
  const { id } = await json(base, 'POST', { kind: 'character' });
  const path = base + '/' + id;
  vi.useFakeTimers();
  const repairing = Promise.withResolvers<void>();
  reply = (signal) => {
    if (upstream.length === 1) return sse('Draft. <tavern_draft>{bad</tavern_draft>');
    repairing.resolve();
    return new Response(new ReadableStream({
      start(controller) {
        if (signal?.aborted) controller.error(signal.reason);
        else signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
    }));
  };
  try {
    const response = await request(path + '/turn/stream', 'POST', { content: 'Repair draft' });
    const body = response.text();
    await repairing.promise;
    await vi.advanceTimersByTimeAsync(120_000);
    const raw = await body;
    expect(raw).toContain('AI_ASSIST_TIMEOUT');
    expect(raw).not.toContain('event: done');
    expect((await json(path)).turns).toMatchObject([
      { role: 'user' }, { role: 'assistant', content: 'Draft. ', changed_fields: [], draft_snapshot: null },
    ]);
    expect((await json(path)).current_draft.name).toBe('');
    expect(await json(path + '/generation')).toEqual({ active: false, cancelling: false });
  } finally { vi.useRealTimers(); }
});

test('hidden draft and reasoning progress extend the budget, but the total ceiling never commits a patch', async () => {
  await addProvider();
  const { id } = await json(base, 'POST', { kind: 'character' });
  const path = base + '/' + id;
  vi.useFakeTimers();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  reply = (signal) => new Response(new ReadableStream({
    start(controller) {
      source = controller;
      controller.enqueue(encode.encode(frame({ content: 'Useful discussion before drafting. <tavern_draft>{"patch":{"name":"' })));
      signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    },
  }));
  try {
    const response = await request(path + '/turn/stream', 'POST', { content: 'Long draft' });
    const body = response.text();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(100_000);
      source.enqueue(encode.encode(frame(i % 2 ? { reasoning_content: 'Thinking of the next detail.' } : { content: 'More' })));
      await vi.advanceTimersByTimeAsync(0);
      expect((await json(path + '/generation')).active).toBe(true);
    }
    // Valid JSON still must not be applied if the provider never finishes.
    source.enqueue(encode.encode(frame({ content: '"}}</tavern_draft>' })));
    await vi.advanceTimersByTimeAsync(100_000);
    const raw = await body;
    expect(raw).toContain('600 秒总时限');
    expect(raw).not.toContain('event: done');
    expect(raw).not.toContain('event: draft\n');
    const detail = await json(path);
    expect(detail.current_draft.name).toBe('');
    expect(detail.turns[1]).toMatchObject({ content: 'Useful discussion before drafting. ', draft_snapshot: null, changed_fields: [] });
    expect(detail.generation_active).toBe(false);
    expect(upstream).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

test('stalled draft times out despite heartbeat and preserves filtered discussion only', async () => {
  await addProvider();
  const { id } = await json(base, 'POST', { kind: 'character' });
  const path = base + '/' + id;
  vi.useFakeTimers();
  reply = (signal) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encode.encode(frame({ content: 'Natural discussion ' + secret + '. ' + patch({ patch: { name: 'Never applied' } }) })));
      signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    },
  }));
  try {
    const response = await request(path + '/turn/stream', 'POST', { content: 'Stalled draft' });
    const body = response.text();
    await vi.advanceTimersByTimeAsync(120_000);
    const raw = await body;
    expect(raw).toContain(': keepalive');
    expect(raw).toContain('连续 120 秒没有新输出');
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain('event: done');
    const detail = await json(path);
    expect(detail.current_draft.name).toBe('');
    expect(detail.turns[1]).toMatchObject({ content: 'Natural discussion [redacted]. ', draft_snapshot: null, changed_fields: [] });
    expect(upstream).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

test('imports only selected lore, retains existing entries and cascades removal of a creator session', async () => {
  await addProvider();
  const book = await json('/lorebooks', 'POST', { name: 'City' });
  const session = await json(base, 'POST', { kind: 'lorebook', target_lorebook_id: book.id });
  const path = base + '/' + session.id;
  reply = () => sse('I wrote two entries.', patch({ lore_ops: [{ op: 'add', entry }, { op: 'add', entry: { ...entry, name: 'Gate' } }] }));
  const update = await turn(session.id, 'Two entries');
  const entries = update.at(-1)?.data.session.current_draft.entries;
  entries[1].selected = false;
  await json(path, 'PATCH', { current_draft: { entries } });
  for (let repeat = 0; repeat < 2; repeat++) {
    expect((await json(path + '/apply', 'POST')).lorebook.entries.map(({ name }: { name: string }) => name)).toEqual(['Canal']);
  }
  await json(path, 'DELETE');
  expect((await request(path)).status).toBe(404);
  expect((await json('/lorebooks/' + book.id)).entries).toHaveLength(1);
});

test('cloud refuses every creator operation for a player', async () => {
  app.closeDatabase();
  init('cloud');
  const register = { username: 'root', display_name: 'Root', password: 'fixture passphrase long' };
  const setup = await request('/auth/setup-admin', 'POST', register);
  expect(setup.status).toBe(201);
  const admin = setup.headers.get('Set-Cookie')!.split(';')[0];
  const draft = await json(base, 'POST', { kind: 'character' }, admin);
  expect(draft.owner_user_id).toBeTruthy();
  const invite = await json('/admin/invites', 'POST', {}, admin);
  const created = await request('/auth/register', 'POST', { ...register, username: 'reader', invite_code: invite.code });
  expect(created.status).toBe(201);
  const player = created.headers.get('Set-Cookie')!.split(';')[0];
  for (const [path, method] of [[base, 'GET'], [base, 'POST'], [base + '/' + draft.id, 'GET'], [base + '/' + draft.id, 'DELETE'],
    [base + '/' + draft.id + '/turn/stream', 'POST'], ['/ai-assist/character', 'POST'], ['/ai-assist/lorebook', 'POST']]) {
    expect((await request(path, method, undefined, player)).status).toBe(403);
  }
});

test('polishing a legacy card preserves fields that exceed the workshop limits when they are not edited', async () => {
  const description = 'x'.repeat(12100);
  const card = await json('/characters', 'POST', { ...draft, description });
  const session = await json(base, 'POST', { kind: 'character', seed_character_id: card.id });
  expect(session.current_draft.description).toHaveLength(12000);
  await json(base + '/' + session.id, 'PATCH', { current_draft: { ...session.current_draft, scenario: 'Edited scenario' } });
  expect((await json(base + '/' + session.id + '/apply', 'POST')).character)
    .toMatchObject({ id: card.id, description, scenario: 'Edited scenario' });
});
