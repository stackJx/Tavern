import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createApp } from '../app.js';
import { solidPng } from '../core/card-parser/png-chunks.js';
import { saveLorebookArt } from '../core/image-gen/art-files.js';
import { openDatabase } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import { seed } from '../db/seed.js';
import { readEnv } from '../env.js';

let dir: string;
let app: ReturnType<typeof createApp>;
let db: ReturnType<typeof openDatabase>;
let repos: ReturnType<typeof createRepositories>;
const password = 'management test passphrase';
function init(mode: 'local' | 'cloud') {
  db = openDatabase();
  migrate(db);
  seed(db);
  repos = createRepositories(db);
  app = createApp(db, dir, async (_url, init) => new Response(new ReadableStream({
    start(controller) {
      const data = JSON.stringify({ choices: [{ delta: { content: 'Continuing the story' } }] });
      controller.enqueue(new TextEncoder().encode('data: ' + data + '\n\n'));
      init?.signal?.addEventListener('abort', () => controller.close(), { once: true });
    },
  })), undefined, readEnv({ TAVERN_MODE: mode }));
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'tavern-manage-')); init('local'); });
afterEach(() => { app.closeDatabase(); rmSync(dir, { recursive: true, force: true }); });
const request = (path: string, method = 'GET', body?: unknown, cookie?: string) =>
  app.request('/api' + path, { method, headers: cookie ? { Cookie: cookie } : undefined,
    body: body === undefined ? undefined : JSON.stringify(body) });
async function json(path: string, method = 'GET', body?: unknown, cookie?: string, status?: number) {
  const response = await request(path, method, body, cookie);
  if (status) expect(response.status, await response.clone().text()).toBe(status);
  else expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}
const token = (response: Response) => response.headers.get('Set-Cookie')!.split(';')[0];
const card = (name: string, cookie?: string) => json('/characters', 'POST', { name, first_mes: 'Hello' }, cookie);
const chat = (character_id: string, cookie?: string, participants?: string[]) =>
  json('/chats', 'POST', { character_id, ...(participants && { chat_mode: 'group', participant_ids: participants }) }, cookie);

test('impact reports dissolve versus remove and forced deletion preserves three-player history and promotes the next member', async () => {
  const a = await card('A');
  const b = await card('B');
  const c = await card('C');
  const solo = await chat(a.id);
  const pair = await chat(a.id, undefined, [a.id, b.id]);
  const trio = await chat(a.id, undefined, [a.id, b.id, c.id]);
  const impact = await json('/characters/' + a.id + '/delete-impact');
  expect(impact.solo_chat_count).toBe(1);
  expect(impact.groups).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: pair.id, participant_count: 2, will_delete_group: true }),
    expect.objectContaining({ id: trio.id, participant_count: 3, will_delete_group: false }),
  ]));
  const blocked = await json('/characters/' + a.id, 'DELETE', undefined, undefined, 409);
  expect(blocked.error).toMatchObject({ code: 'CHARACTER_IN_GROUP', details: { groups: impact.groups } });
  await json('/characters/' + a.id + '?force=true', 'DELETE');
  const extra = await card('D');
  const result = await json('/characters/batch-delete', 'POST', { ids: [extra.id, 'missing', extra.id] });
  expect(result).toMatchObject({ deleted_ids: [extra.id], skipped: [{ id: 'missing', code: 'NOT_FOUND' }] });
  expect((await request('/chats/' + pair.id)).status).toBe(404);
  expect((await request('/chats/' + solo.id)).status).toBe(404);
  const room = await json('/chats/' + trio.id);
  expect(room.character_id).toBe(b.id);
  expect(room.participants.map(({ character_id }: { character_id: string }) => character_id)).toEqual([b.id, c.id]);
  expect(room.messages.map(({ id }: { id: string }) => id)).toEqual(trio.messages.map(({ id }: { id: string }) => id));
});

test('cloud prevents forced deletion of a card used by another account and skips inaccessible or active player chats', async () => {
  app.closeDatabase();
  init('cloud');
  const admin = token(await request('/auth/setup-admin', 'POST', { username: 'admin', display_name: 'Admin', password }));
  const provider = await json('/providers', 'POST', {
    name: 'Mock', type: 'openai_compatible', base_url: 'https://fixture.test', api_key: 'fixture', default_model: 'mock',
  }, admin);
  expect(provider.id).toBeTruthy();
  async function player(username: string) {
    const invite = await json('/admin/invites', 'POST', {}, admin);
    return token(await request('/auth/register', 'POST', { username, display_name: username, password, invite_code: invite.code }));
  }
  const first = await player('first');
  const second = await player('second');
  const a = await card('A', admin);
  const own = await chat(a.id, first);
  const busy = await chat(a.id, first);
  const foreign = await chat(a.id, second);
  const impact = await json('/characters/' + a.id + '/delete-impact', 'GET', undefined, admin);
  expect(impact).toMatchObject({ other_user_chat_count: 3, solo_chat_count: 0 });
  const blocked = await json('/characters/' + a.id + '?force=true', 'DELETE', undefined, admin, 409);
  expect(blocked.error).toMatchObject({ code: 'CHARACTER_IN_USE', details: { other_user_chat_count: 3 } });
  expect((await request('/assets/lorebooks/secret/cover.png', 'GET', undefined, first)).status).toBe(403);
  expect((await request('/assets/creator-drafts/secret/art.png', 'GET', undefined, first)).status).toBe(403);
  const stream = await request('/chats/' + busy.id + '/messages/stream', 'POST', { mode: 'send', content: 'Continue' }, first);
  expect(stream.ok, stream.ok ? undefined : await stream.text()).toBe(true);
  const reader = stream.body!.getReader();
  await reader.read();
  try {
    const result = await json('/chats/batch-delete', 'POST', { ids: [own.id, foreign.id, busy.id] }, first);
    expect(result).toMatchObject({ deleted_ids: [own.id], skipped: [
      { id: foreign.id, code: 'NOT_FOUND' }, { id: busy.id, code: 'GENERATION_ACTIVE' },
    ] });
    expect((await request('/chats/' + foreign.id, 'GET', undefined, second)).status).toBe(200);
  } finally {
    await request('/chats/' + busy.id + '/messages/abort', 'POST', undefined, first);
    while (!(await reader.read()).done) { /* Drain the aborted stream. */ }
  }
});

test('worldbook and entry deletion clear visual references and remove just the affected pictures', async () => {
  const a = await card('A');
  const story = await chat(a.id);
  const book = await json('/lorebooks', 'POST', { name: 'World' });
  const entry = await json('/lorebooks/' + book.id + '/entries', 'POST', { name: 'Gate' });
  const root = join(dir, 'assets');
  const cover = saveLorebookArt(root, book.id, 'cover', 'png', solidPng());
  const picture = saveLorebookArt(root, book.id, 'entry', 'png', solidPng(), entry.id);
  repos.lorebooks.update(book.id, { cover_path: cover });
  repos.lorebooks.entries.update(entry.id, { image_path: picture });
  repos.chats.update(story.id, { active_lorebook_ids: [book.id], visual_config: {
    ...story.visual_config, background_path: picture, portrait_asset_path: cover,
  } });
  expect(await json('/lorebooks/' + book.id + '/delete-impact')).toMatchObject({ referenced_background_chat_count: 1, entry_count: 1 });
  const entries = await json('/lorebooks/' + book.id + '/entries/batch-delete', 'POST', { ids: [entry.id, 'other'] });
  expect(entries).toMatchObject({ deleted_ids: [entry.id], skipped: [{ code: 'NOT_FOUND' }] });
  expect(existsSync(join(root, picture))).toBe(false);
  expect(existsSync(join(root, cover))).toBe(true);
  expect(repos.chats.get(story.id)?.visual_config).toMatchObject({ background_path: null, portrait_asset_path: cover });
  expect((await json('/lorebooks/batch-delete', 'POST', { ids: [book.id] })).deleted_ids).toEqual([book.id]);
  expect(repos.chats.get(story.id)).toMatchObject({ active_lorebook_ids: [], visual_config: { portrait_asset_path: null } });
  expect(existsSync(join(root, 'lorebooks', book.id))).toBe(false);
});


test('optional embedded-worldbook cleanup preserves reused books and removes exclusive art', async () => {
  const a = await card('A');
  const b = await card('B');
  const shared = await json('/lorebooks', 'POST', { name: 'Shared world' });
  repos.characters.update(a.id, { embedded_lorebook_id: shared.id });
  repos.characters.setBindings(b.id, [shared.id]);
  expect((await json('/characters/' + a.id + '/delete-impact')).exclusive_embedded_lorebook).toBeNull();
  await json('/characters/' + a.id + '?deleteEmbeddedLorebook=true', 'DELETE');
  expect(repos.lorebooks.get(shared.id)).toBeDefined();
  repos.characters.update(b.id, { embedded_lorebook_id: shared.id });
  const picture = saveLorebookArt(join(dir, 'assets'), shared.id, 'cover', 'png', solidPng());
  repos.lorebooks.update(shared.id, { cover_path: picture });
  expect((await json('/characters/' + b.id + '/delete-impact')).exclusive_embedded_lorebook).toMatchObject({ id: shared.id });
  await json('/characters/' + b.id + '?deleteEmbeddedLorebook=true', 'DELETE');
  expect(repos.lorebooks.get(shared.id)).toBeUndefined();
  expect(existsSync(join(dir, 'assets', picture))).toBe(false);
});
