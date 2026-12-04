import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { CreatorJob, PublicUser } from '@tavern/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApp } from '../app.js';
import { all, one, openDatabase, run } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import { migrate } from '../db/migrations.js';
import { createRepositories } from '../db/repositories/index.js';
import * as creator from '../core/ai-assist/co-creator.js';
import { creatorRevision, createCreatorJobRunner } from '../core/ai-assist/creator-job-runner.js';
import { createAdapters } from '../core/providers/index.js';
import { cloudScope } from '../core/cloud/scope.js';
import { exportBackup, stageBackup, unpackBackup } from '../core/backup/index.js';

const base = '/api/ai-assist/sessions';
const secret = 'private-creator-job-api-key';
let dir: string;
let db: Database;
let app: ReturnType<typeof createApp>;
let providerId: string;
let settle: (() => void)[];
const request = (path: string, method = 'GET', body?: unknown, signal?: AbortSignal) => app.request(path, {
  method, signal, body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
});
async function json(path: string, method = 'GET', body?: unknown) {
  const response = await request(path, method, body);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}
const newSession = () => json(base, 'POST', { kind: 'character', provider_id: providerId });
const payload = (request_id = 'request-0001') => ({ request_id, content: 'Help design the keeper.' });
async function terminal(sessionId: string, jobId: string, status = 'completed'): Promise<CreatorJob> {
  let result: CreatorJob | undefined;
  await vi.waitFor(async () => {
    result = await json(`${base}/${sessionId}/jobs/${jobId}`);
    expect(result?.status).toBe(status);
  });
  return result!;
}
function gate() {
  const result = Promise.withResolvers<Awaited<ReturnType<typeof creator.coCreate>>>();
  settle.push(() => result.resolve({ content: 'Finished discussion.' }));
  return result;
}
function init() {
  db = openDatabase(join(dir, 'tavern.db'));
  migrate(db);
  app = createApp(db, dir, async () => new Response('data: [DONE]\n\n'));
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tavern-creator-jobs-'));
  settle = [];
  init();
  const provider = await json('/api/providers', 'POST', { name: 'Mock', type: 'openai_compatible', base_url: 'https://fixture.test', api_key: secret, default_model: 'mock' });
  providerId = provider.id;
  vi.spyOn(creator, 'coCreate').mockResolvedValue({ content: 'Finished discussion.' });
});
afterEach(async () => {
  for (const finish of settle) finish();
  vi.useRealTimers();
  await app.closeDatabase();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

test('returns 202 while work runs; disconnect is harmless; latest includes terminal and retries never bill twice', async () => {
  const slow = gate();
  let upstreamSignal: AbortSignal | undefined;
  vi.mocked(creator.coCreate).mockImplementation(async ({ signal, emit }) => {
    upstreamSignal = signal;
    await emit('delta', { text: 'Safe discussion. ' });
    return slow.promise;
  });
  const session = await newSession();
  expect(await json(`${base}/${session.id}/jobs/latest`)).toBeNull();
  const disconnect = new AbortController();
  const accepted = await request(`${base}/${session.id}/jobs`, 'POST', payload(), disconnect.signal);
  expect(accepted.status).toBe(202);
  const job = await accepted.json();
  disconnect.abort();
  expect(upstreamSignal?.aborted).toBe(false);
  expect((await json(`${base}/${session.id}/jobs/latest`)).id).toBe(job.id);
  expect((await json(`${base}/${session.id}/jobs/${job.id}`)).text).toBe('Safe discussion. ');
  expect((await request(`${base}/${session.id}/jobs`, 'POST', payload('different-key'))).status).toBe(409);
  expect((await request(`${base}/${session.id}`, 'DELETE')).status).toBe(409);
  expect((await request(`${base}/${session.id}/turn/stream`, 'POST', { content: 'Legacy' })).status).toBe(409);
  slow.resolve({ warning: undefined, content: 'Completed.', patch: { patch: { name: 'Keeper' } } });
  const done = await terminal(session.id, job.id);
  expect(done).toMatchObject({ applied: true, result: { draft: { name: 'Keeper' } }, error: null });
  expect((await json(`${base}/${session.id}`)).turns).toHaveLength(2);
  await json(`/api/providers/${providerId}`, 'DELETE');
  const replay = await request(`${base}/${session.id}/jobs`, 'POST', payload());
  expect(replay.status).toBe(200);
  expect((await replay.json()).id).toBe(job.id);
  const changed = await request(`${base}/${session.id}/jobs`, 'POST', { ...payload(), content: 'Different' });
  expect(changed.status).toBe(409);
  expect(await changed.json()).toMatchObject({ error: { code: 'CREATOR_JOB_REQUEST_CONFLICT' } });
  expect(creator.coCreate).toHaveBeenCalledTimes(1);
  const latest = await json(`${base}/${session.id}/jobs/latest`);
  expect(latest.status).toBe('completed');
  expect(JSON.stringify(latest)).not.toMatch(/input_json|snapshot_json|provider_signature|api_key/);
  expect(one(db, 'SELECT input_json, snapshot_json FROM creator_jobs WHERE id = ?', job.id)).toMatchObject({ input_json: null, snapshot_json: null });
});

test('bounds concurrency/queue and cancels queued work without a provider call', async () => {
  const slow = gate();
  vi.mocked(creator.coCreate).mockImplementation(() => slow.promise);
  const jobs: { session: string; job: string }[] = [];
  for (let index = 0; index < 22; index++) {
    const session = await newSession();
    const accepted = await request(`${base}/${session.id}/jobs`, 'POST', payload());
    expect(accepted.status).toBe(202);
    jobs.push({ session: session.id, job: (await accepted.json()).id });
  }
  expect(creator.coCreate).toHaveBeenCalledTimes(2);
  const full = await newSession();
  const overflow = await request(`${base}/${full.id}/jobs`, 'POST', payload());
  expect(overflow.status).toBe(429);
  expect(await overflow.json()).toMatchObject({ error: { code: 'CREATOR_JOB_QUEUE_FULL' } });
  const queued = jobs[2];
  expect((await json(`${base}/${queued.session}/jobs/${queued.job}/cancel`, 'POST')).status).toBe('cancelled');
  expect((await json(`${base}/${queued.session}`)).turns).toHaveLength(0);
  expect(creator.coCreate).toHaveBeenCalledTimes(2);
  // Cancel all queued tasks to avoid launching unnecessary calls in cleanup.
  for (const item of jobs.slice(3)) await json(`${base}/${item.session}/jobs/${item.job}/cancel`, 'POST');
  slow.resolve({ warning: undefined, content: 'Finished.' });
  await terminal(jobs[0].session, jobs[0].job);
  await terminal(jobs[1].session, jobs[1].job);
});

test('running cancel bounds noncooperative adapters, preserves safe discussion once, and ignores late patches', async () => {
  const slow = gate();
  vi.mocked(creator.coCreate).mockImplementation(async ({ emit }) => {
    await emit('delta', { text: 'Keep this safe discussion.' });
    return slow.promise;
  });
  const session = await newSession();
  vi.useFakeTimers();
  const job = await json(`${base}/${session.id}/jobs`, 'POST', payload());
  const edit = { ...session.current_draft, description: 'Manual edit survives cancel' };
  await json(`${base}/${session.id}`, 'PATCH', { current_draft: edit });
  expect((await json(`${base}/${session.id}/jobs/${job.id}/cancel`, 'POST')).status).toBe('cancelling');
  await vi.advanceTimersByTimeAsync(501);
  expect((await json(`${base}/${session.id}/jobs/${job.id}`))).toMatchObject({ status: 'cancelled', reasoning: '', result: null });
  slow.resolve({ warning: undefined, content: 'Late prose', patch: { patch: { name: 'Never apply' } } });
  await vi.advanceTimersByTimeAsync(1);
  const detail = await json(`${base}/${session.id}`);
  expect(detail.current_draft).toEqual(edit);
  expect(detail.turns).toHaveLength(2);
  expect(detail.turns[1]).toMatchObject({ content: 'Keep this safe discussion.', draft_snapshot: null });
  expect((await json(`${base}/${session.id}/jobs/${job.id}/cancel`, 'POST')).status).toBe('cancelled');
});

test('manual edits yield a candidate, apply uses CAS and current locks, and repeated apply never appends again', async () => {
  const slow = gate();
  vi.mocked(creator.coCreate).mockImplementation(() => slow.promise);
  const session = await newSession();
  const job = await json(`${base}/${session.id}/jobs`, 'POST', payload());
  await json(`${base}/${session.id}`, 'PATCH', { current_draft: { ...session.current_draft, description: 'Live description' }, locked_fields: ['name'] });
  slow.resolve({ warning: undefined, content: 'A candidate.', patch: { patch: { name: 'AI name', scenario: 'AI scenario' } } });
  const conflict = await terminal(session.id, job.id, 'conflict');
  expect(conflict.applied).toBe(false);
  expect(conflict.result?.draft).toMatchObject({ name: 'AI name', scenario: 'AI scenario' });
  let detail = await json(`${base}/${session.id}`);
  expect(detail.current_draft).toMatchObject({ name: '', description: 'Live description', scenario: '' });
  expect(detail.turns[1].draft_snapshot).toBeNull();
  await json(`${base}/${session.id}`, 'PATCH', { current_draft: { ...detail.current_draft, first_mes: 'Latest greeting' } });
  expect((await request(`${base}/${session.id}/jobs/${job.id}/apply`, 'POST', { expected_revision: conflict.current_revision })).status).toBe(409);
  const fresh = await json(`${base}/${session.id}/jobs/${job.id}`);
  const applied = await json(`${base}/${session.id}/jobs/${job.id}/apply`, 'POST', { expected_revision: fresh.current_revision });
  expect(applied).toMatchObject({ status: 'completed', applied: true });
  await json(`${base}/${session.id}/jobs/${job.id}/apply`, 'POST', { expected_revision: fresh.current_revision });
  detail = await json(`${base}/${session.id}`);
  expect(detail.current_draft).toMatchObject({ name: '', description: 'Live description', first_mes: 'Latest greeting', scenario: 'AI scenario' });
  expect(detail.turns).toHaveLength(2);
});

test('delayed captured inputs never overwrite newer saved draft/settings at acceptance', async () => {
  const slow = gate();
  vi.mocked(creator.coCreate).mockImplementation(() => slow.promise);
  const session = await newSession();
  await json(`${base}/${session.id}`, 'PATCH', { current_draft: { ...session.current_draft, name: 'New manual name' }, model_override: 'new-model' });
  const job = await json(`${base}/${session.id}/jobs`, 'POST', { ...payload(), current_draft: session.current_draft, model_override: null });
  expect((await json(`${base}/${session.id}`))).toMatchObject({ current_draft: { name: 'New manual name' }, model_override: 'new-model' });
  slow.resolve({ warning: undefined, content: 'Older candidate', patch: { patch: { name: 'Old input result' } } });
  await terminal(session.id, job.id, 'conflict');
  expect((await json(`${base}/${session.id}`)).current_draft.name).toBe('New manual name');
});

test('every read/write denies another owner with 404 and detached append keeps its owner scope', async () => {
  const slow = gate();
  vi.mocked(creator.coCreate).mockImplementation(() => slow.promise);
  const user = (id: string): PublicUser => ({ id, username: id, display_name: id, role: 'admin', status: 'active', daily_message_limit: null, daily_token_limit: null, created_at: '', updated_at: '' });
  const owner = { user: user('owner-a'), ip: '' };
  const other = { user: user('owner-b'), ip: '' };
  const session = await cloudScope.run(owner, newSession);
  const job = await cloudScope.run(owner, () => json(`${base}/${session.id}/jobs`, 'POST', payload()));
  await cloudScope.run(other, async () => {
    for (const [suffix, method, body] of [
      ['/latest', 'GET'], [`/${job.id}`, 'GET'], [`/${job.id}/cancel`, 'POST'],
      [`/${job.id}/apply`, 'POST', { expected_revision: job.current_revision }], ['', 'POST', payload()],
    ] as const) expect((await request(`${base}/${session.id}/jobs${suffix}`, method, body)).status).toBe(404);
  });
  slow.resolve({ warning: undefined, content: 'Owner discussion', patch: { patch: { name: 'Owned result' } } });
  await cloudScope.run(owner, () => terminal(session.id, job.id));
  const detail = await cloudScope.run(owner, () => json(`${base}/${session.id}`));
  expect(detail).toMatchObject({ owner_user_id: 'owner-a', current_draft: { name: 'Owned result' } });
  expect(detail.turns).toHaveLength(2);
});

test('provider changes during queue fail safely; accepted input replay still works', async () => {
  const slow = gate();
  vi.mocked(creator.coCreate).mockImplementation(() => slow.promise);
  const first = await newSession();
  const second = await newSession();
  const third = await newSession();
  await json(`${base}/${first.id}/jobs`, 'POST', payload());
  await json(`${base}/${second.id}/jobs`, 'POST', payload());
  const queued = await json(`${base}/${third.id}/jobs`, 'POST', payload());
  await json(`/api/providers/${providerId}`, 'PATCH', { base_url: 'https://different.test' });
  slow.resolve({ warning: undefined, content: 'Done.' });
  const failed = await terminal(third.id, queued.id, 'failed');
  expect(failed.error?.code).toBe('PROVIDER_CHANGED');
  expect(creator.coCreate).toHaveBeenCalledTimes(2);
  expect((await json(`${base}/${third.id}/jobs`, 'POST', payload())).id).toBe(queued.id);
});

test('restart interrupts all orphaned statuses without provider calls; revisions ignore timestamps and key order', async () => {
  const sessions = await Promise.all([newSession(), newSession(), newSession()]);
  const jobs = [];
  for (const session of sessions) jobs.push(await json(`${base}/${session.id}/jobs`, 'POST', payload()));
  for (let i = 0; i < sessions.length; i++) await terminal(sessions[i].id, jobs[i].id);
  await app.closeDatabase();
  const disk = openDatabase(join(dir, 'tavern.db'));
  for (const [index, status] of ['queued', 'running', 'cancelling'].entries()) run(disk, 'UPDATE creator_jobs SET status = ? WHERE id = ?', status, jobs[index].id);
  disk.close();
  vi.mocked(creator.coCreate).mockClear();
  init();
  for (let i = 0; i < sessions.length; i++) expect(await json(`${base}/${sessions[i].id}/jobs/latest`)).toMatchObject({ status: 'interrupted', error: { code: 'CREATOR_JOB_INTERRUPTED' } });
  expect(creator.coCreate).not.toHaveBeenCalled();
  expect(creatorRevision(sessions[0])).toBe(creatorRevision({ ...sessions[0], updated_at: 'later', current_draft: Object.fromEntries(Object.entries(sessions[0].current_draft).reverse()) } as typeof sessions[0]));
});

test('restore blocks active tasks; backup staging interrupts copied jobs; shutdown fences and drains late work', async () => {
  const slow = gate();
  vi.mocked(creator.coCreate).mockImplementation(async ({ emit }) => { await emit('delta', { text: 'Safe checkpoint' }); return slow.promise; });
  const session = await newSession();
  const backupBefore = exportBackup(db, join(dir, 'assets'), true);
  const job = await json(`${base}/${session.id}/jobs`, 'POST', payload());
  const form = new FormData();
  form.append('file', new Blob([backupBefore.bytes]), 'backup.zip');
  expect((await request('/api/backup/restore', 'POST', form)).status).toBe(409);
  const copy = stageBackup(dir, unpackBackup(Buffer.from(exportBackup(db, join(dir, 'assets'), true).bytes)));
  const staged = openDatabase(join(copy, 'tavern.db'));
  expect(one(staged, 'SELECT status FROM creator_jobs WHERE id = ?', job.id)?.status).toBe('interrupted');
  staged.close();
  const closing = app.closeDatabase();
  const check = openDatabase(join(dir, 'tavern.db'));
  expect(one(check, 'SELECT status FROM creator_jobs WHERE id = ?', job.id)?.status).toBe('interrupted');
  slow.resolve({ warning: undefined, content: 'Late', patch: { patch: { name: 'Not committed' } } });
  await closing;
  expect(JSON.parse(String(one(check, 'SELECT current_draft_json FROM ai_creator_sessions WHERE id = ?', session.id)?.current_draft_json)).name).toBe('');
  expect(all(check, 'SELECT * FROM ai_creator_turns WHERE session_id = ?', session.id)).toHaveLength(0);
  check.close();
});

test('timeout persists useful error and bounded filtered prose, clearing reasoning and avoiding raw errors', async () => {
  // A directly configured runner makes timeout policy deterministic without waiting 120s.
  const repos = createRepositories(db);
  const runner = createCreatorJobRunner({ db, repos, adapters: createAdapters(), active: new Map(),
    timeouts: { initialMs: 25, idleMs: 25, totalMs: 100, cancelGraceMs: 5 } });
  const slow = gate();
  vi.mocked(creator.coCreate).mockImplementation(async ({ emit }) => {
    await emit('delta', { text: 'x'.repeat(100_000) });
    await emit('reasoning', { text: 'r'.repeat(100_000) });
    return slow.promise;
  });
  const session = await newSession();
  const accepted = runner.submit(session.id, payload());
  await vi.waitFor(() => expect(runner.get(session.id, accepted.job.id).status).toBe('failed'));
  const failed = runner.get(session.id, accepted.job.id);
  expect(failed).toMatchObject({ error: { code: 'AI_ASSIST_TIMEOUT' }, reasoning: '', result: null });
  expect(failed.text).toHaveLength(64_000);
  const detail = repos.aiCreator.detail(session.id)!;
  expect(detail.turns[1].content).toHaveLength(64_000);
  expect(detail.turns[1].draft_snapshot).toBeNull();
  await runner.shutdown();
});

test('queued tasks expire without a provider call and release their session reservation', async () => {
  const runner = createCreatorJobRunner({ db, repos: createRepositories(db), adapters: createAdapters(), active: new Map(),
    maxConcurrent: 1, maxQueued: 1, queueTimeoutMs: 15 });
  const slow = gate();
  vi.mocked(creator.coCreate).mockImplementation(() => slow.promise);
  const first = await newSession();
  const second = await newSession();
  runner.submit(first.id, payload());
  const queued = runner.submit(second.id, payload());
  await vi.waitFor(() => expect(runner.get(second.id, queued.job.id).status).toBe('failed'));
  expect(runner.get(second.id, queued.job.id).error?.code).toBe('CREATOR_JOB_QUEUE_TIMEOUT');
  expect(runner.hasSession(second.id)).toBe(false);
  expect(one(db, 'SELECT input_json, snapshot_json FROM creator_jobs WHERE id = ?', queued.job.id)).toMatchObject({ input_json: null, snapshot_json: null });
  expect(creator.coCreate).toHaveBeenCalledTimes(1);
  slow.resolve({ content: 'Done.' });
  await runner.shutdown();
});

test('new submissions reopen saved sessions without changing fields; replays never touch saved status', async () => {
  const session = await newSession();
  const repos = createRepositories(db);
  repos.aiCreator.update(session.id, { status: 'saved', model_override: 'existing-model' });
  const job = await json(`${base}/${session.id}/jobs`, 'POST', payload());
  expect(repos.aiCreator.get(session.id)).toMatchObject({ status: 'draft', current_draft: session.current_draft, model_override: 'existing-model' });
  await terminal(session.id, job.id);
  repos.aiCreator.update(session.id, { status: 'saved' });
  run(db, "UPDATE ai_creator_sessions SET updated_at = 'original-timestamp' WHERE id = ?", session.id);
  const replay = await request(`${base}/${session.id}/jobs`, 'POST', payload());
  expect(replay.status).toBe(200);
  expect(repos.aiCreator.get(session.id)).toMatchObject({ status: 'saved', updated_at: 'original-timestamp' });
  expect(creator.coCreate).toHaveBeenCalledTimes(1);
});

test('upstream failure clears reasoning/result and records only safe error diagnostics', async () => {
  vi.mocked(creator.coCreate).mockImplementation(async ({ emit }) => {
    await emit('delta', { text: 'Already filtered discussion.' });
    await emit('reasoning', { text: 'Private transient reasoning.' });
    throw new Error('Provider failure exposed ' + secret);
  });
  const session = await newSession();
  const job = await json(`${base}/${session.id}/jobs`, 'POST', payload());
  expect(await terminal(session.id, job.id, 'failed')).toMatchObject({ result: null, reasoning: '', error: { code: 'AI_ASSIST_UPSTREAM' } });
  const records = all(db, "SELECT * FROM diagnostic_events WHERE source = 'server_background' AND code = 'AI_ASSIST_UPSTREAM'");
  expect(records).toHaveLength(1);
  expect(JSON.stringify(records)).not.toContain(secret);
  expect(JSON.stringify(one(db, 'SELECT * FROM creator_jobs WHERE id = ?', job.id))).not.toContain(secret);
  expect((await json(`${base}/${session.id}`)).turns[1]).toMatchObject({ content: 'Already filtered discussion.', draft_snapshot: null });
});

test('real coCreate credential filters protect job progress, candidate, and persisted private snapshot', async () => {
  vi.mocked(creator.coCreate).mockRestore();
  await app.closeDatabase();
  db = openDatabase(join(dir, 'tavern.db'));
  const frame = (delta: object) => 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n';
  app = createApp(db, dir, async () => new Response(frame({ reasoning_content: secret })
    + frame({ content: 'Natural ' + secret + '. <tavern_draft>' + JSON.stringify({ patch: { name: secret } }) + '</tavern_draft>' }) + 'data: [DONE]\n\n'));
  const session = await newSession();
  const job = await json(`${base}/${session.id}/jobs`, 'POST', payload());
  const done = await terminal(session.id, job.id);
  expect(done.text).toContain('[redacted]');
  expect(done.reasoning).toContain('[redacted]');
  expect(done.result?.draft).toMatchObject({ name: '[redacted]' });
  expect(JSON.stringify(one(db, 'SELECT * FROM creator_jobs WHERE id = ?', job.id))).not.toContain(secret);
});
