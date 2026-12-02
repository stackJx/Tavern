import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { createApp } from '../app.js';
import { openDatabase, one } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { solidPng } from '../core/card-parser/png-chunks.js';
import { stageBackup, unpackBackup } from '../core/backup/index.js';

let app: ReturnType<typeof createApp>, db: ReturnType<typeof openDatabase>, dir: string;
let gates: { release: () => void; signal: AbortSignal }[];
const path = '/image-jobs';
const req = (p: string, method = 'GET', body?: unknown, signal?: AbortSignal) =>
  app.request('/api' + p, { method, body: body === undefined ? undefined : JSON.stringify(body), signal });
async function json(p: string, method = 'GET', body?: unknown) {
  const r = await req(p, method, body);
  expect(r.ok, await r.clone().text()).toBe(true);
  return r.json();
}
const art = (id: string) => ({
  kind: 'character_art',
  character_id: id,
  args: { target: 'portrait', prompt: 'draw fixture-key Bearer extra-token-secret', api_key: 'secret' },
});
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'image-jobs-'));
  db = openDatabase(join(dir, 'tavern.db'));
  migrate(db);
  gates = [];
  app = createApp(db, dir, async (url, init) => {
    if (String(url).includes('/models')) return Response.json({ data: [] });
    const signal = init!.signal!;
    await new Promise<void>((release, reject) => {
      gates.push({ release, signal });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    if (String(url).includes('chat/completions'))
      return new Response(
        'data: ' +
          JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    prompt: 'An illustrated scene at the station with two characters in the rain.',
                  }),
                },
              },
            ],
          }) +
          '\n\ndata: [DONE]\n\n',
      );
    return Response.json({ data: [{ b64_json: solidPng().toString('base64') }] });
  });
  await json('/image-providers', 'POST', {
    name: 'Image',
    type: 'openai_compatible',
    base_url: 'https://mock.test',
    api_key: 'fixture-key',
  });
});
afterEach(() => {
  app.closeDatabase();
  rmSync(dir, { recursive: true, force: true });
});
test.each(['character_art', 'world_art', 'creator_art', 'chat_illustration'])(
  '%s survives disconnection through prompting and rendering and saves the target',
  async (kind) => {
    await json('/providers', 'POST', {
      name: 'Text',
      type: 'openai_compatible',
      base_url: 'https://text.test',
      default_model: 'text',
    });
    const card = await json('/characters', 'POST', { name: 'Guide', first_mes: 'A traveler arrives.' });
    const book = await json('/lorebooks', 'POST', { name: 'Station' });
    const session = await json('/ai-assist/sessions', 'POST', { kind: 'character' });
    const chat = await json('/chats', 'POST', { character_id: card.id });
    const message = (await json('/chats/' + chat.id)).messages[0];
    const inputs: Record<string, unknown> = {
      character_art: { character_id: card.id, args: { target: 'portrait' } },
      world_art: { lorebook_id: book.id, args: { target: 'cover' } },
      creator_art: { session_id: session.id, args: {} },
      chat_illustration: { chat_id: chat.id, message_id: message.id, args: {} },
    };
    const controller = new AbortController();
    const response = await req(path, 'POST', { kind, ...(inputs[kind] as object) }, controller.signal);
    expect(response.status).toBe(202);
    const { job } = await response.json();
    expect(job.status).toBe('queued');
    controller.abort();
    const status = async () => (await json(path + '/' + job.id)).job;
    expect((await status()).status).toBe('prompting');
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    gates[0].release();
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    expect((await status()).status).toBe('rendering');
    gates[1].release();
    await vi.waitFor(async () => expect((await status()).status).toBe('succeeded'));
    const { result } = await status();
    expect(existsSync(join(dir, 'assets', result.asset_path))).toBe(true);
    const target =
      kind === 'character_art'
        ? await json('/characters/' + card.id)
        : kind === 'world_art'
          ? await json('/lorebooks/' + book.id)
          : kind === 'creator_art'
            ? await json('/ai-assist/sessions/' + session.id)
            : await json('/chats/' + chat.id);
    expect(JSON.stringify(target)).toContain(result.uri ?? result.asset_path);
  },
);
test('limits concurrency and backlog, redacts stored input, deduplicates, cancels and guards restores', async () => {
  const ids: string[] = [];
  const characters: string[] = [];
  for (let i = 0; i < 15; i++) {
    const card = await json('/characters', 'POST', { name: 'Guide ' + i });
    characters.push(card.id);
    const r = await req(path, 'POST', art(card.id));
    if (i === 14) {
      expect(r.status).toBe(429);
      break;
    }
    expect(r.status).toBe(202);
    const { job } = await r.json();
    ids.push(job.id);
    if (!i) {
      expect(JSON.stringify(job.request)).not.toMatch(/fixture-key|api_key|extra-token-secret/);
      expect((await (await req(path, 'POST', art(card.id))).json()).error).toMatchObject({
        code: 'IMAGE_JOB_ACTIVE',
        details: { job: { id: job.id } },
      });
    }
  }
  expect(gates).toHaveLength(2);
  const bytes = await (await req('/backup/export')).arrayBuffer();
  const staged = stageBackup(dir, unpackBackup(Buffer.from(bytes)));
  const copy = openDatabase(join(staged, 'tavern.db'));
  expect(one(copy, 'SELECT count(*) n FROM image_jobs')?.n).toBe(0);
  copy.close();
  const form = new FormData();
  form.set('file', new File([bytes], 'backup.zip'));
  const restore = await app.request('/api/backup/restore', { method: 'POST', body: form });
  expect((await restore.json()).error.code).toBe('RESTORE_BUSY');
  for (const id of [ids[2], ids[0]]) expect((await json(path + '/' + id + '/cancel', 'POST')).job.status).toBe('cancelled');
  expect(gates[0].signal.aborted).toBe(true);
  expect(one(db, "SELECT COUNT(*) n FROM diagnostic_events WHERE source='server_upstream'")?.n).toBe(0);
  for (const id of [characters[0], characters[2]]) expect(existsSync(join(dir, 'assets', id))).toBe(false);
  const filtered = await json(path + '?kind=character_art&target_id=' + characters[1] + '&window_minutes=0');
  expect(filtered.jobs.map((job: { id: string }) => job.id)).toEqual([ids[1]]);
  expect((await req(path + '/' + ids[1], 'DELETE')).status).toBe(409);
  const cancelled = (await json(path + '/' + ids[0])).job;
  expect((await json(path + '/' + ids[0] + '/cancel', 'POST')).job).toEqual(cancelled);
  await json(path + '/' + ids[0], 'DELETE');
  expect((await req(path + '/' + ids[0])).status).toBe(404);
});
test.each(['delete', 'edit'])('rejects stale illustration on %s', async (action) => {
  const card = await json('/characters', 'POST', { name: 'Guide', first_mes: 'Original' });
  const chat = await json('/chats', 'POST', { character_id: card.id });
  const m = (await json('/chats/' + chat.id)).messages[0];
  const { job } = await json(path, 'POST', {
    kind: 'chat_illustration',
    chat_id: chat.id,
    message_id: m.id,
    auto_prompt: false,
    args: {},
  });
  if (action === 'delete') db.prepare('DELETE FROM messages WHERE id=?').run(m.id);
  else db.prepare("UPDATE messages SET content='changed',swipes_json='[\"changed\"]' WHERE id=?").run(m.id);
  gates[0].release();
  await vi.waitFor(async () =>
    expect((await json(path + '/' + job.id)).job.error_code).toBe(action === 'delete' ? 'TARGET_DELETED' : 'SWIPE_CHANGED'),
  );
  expect(one(db, 'SELECT COUNT(*) n FROM message_illustrations')?.n).toBe(0);
});
test('recovers abandoned records on startup', () => {
  db.exec(
    "INSERT INTO image_jobs(id,kind,status,dedupe_key,target_id,created_at,updated_at) VALUES('abandoned','world_art','rendering','x','x',datetime('now'),datetime('now'))",
  );
  const other = createApp(openDatabase(join(dir, 'tavern.db')), dir);
  try {
    expect(one(db, "SELECT error_code FROM image_jobs WHERE id='abandoned'")?.error_code).toBe('SERVER_RESTARTED');
  } finally {
    other.closeDatabase();
  }
});

test('removing the character before the upstream responds leaves no portrait file', async () => {
  const card = await json('/characters', 'POST', { name: 'Temporary' });
  const { job } = await json(path, 'POST', art(card.id));
  db.prepare('DELETE FROM characters WHERE id=?').run(card.id);
  gates[0].release();
  await vi.waitFor(async () => expect((await json(path + '/' + job.id)).job.error_code).toBe('TARGET_DELETED'));
  expect(existsSync(join(dir, 'assets', card.id))).toBe(false);
});
