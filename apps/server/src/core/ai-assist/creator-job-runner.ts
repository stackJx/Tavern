import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { nanoid } from 'nanoid';
import {
  creatorCharacterDraftSchema, creatorLorebookDraftSchema, creatorJobSchema, creatorLockableFieldSchema,
} from '@tavern/shared';
import type { AiCreatorSession, AiCreatorSseEvents, CreatorDraft, CreatorJob, CreatorJobInput, CreatorLockableField } from '@tavern/shared';
import { one, run, transaction } from '../../db/connection.js';
import type { DiagnosticsService } from '../diagnostics/index.js';
import type { Database, Row } from '../../db/connection.js';
import type { Repositories } from '../../db/repositories/index.js';
import { ApiError, parse, requireFound } from '../../routes/http.js';
import type { createAdapters } from '../providers/index.js';
import { coCreate } from './co-creator.js';
import type { ActiveCreatorStreams } from './co-creator.js';
import { createCreatorTimeout } from './creator-timeout.js';
import { mergeDraftPatch } from './merge.js';

export const creatorJobTextLimit = 64_000;
const activeStatuses = "('queued', 'running', 'cancelling')";
const stamp = () => new Date().toISOString();
// Arrays preserve order; object key order (including nested draft fields) is irrelevant.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value)
    .filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}';
  return JSON.stringify(value) ?? 'null';
}
const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
function providerSignature(provider: Parameters<typeof coCreate>[0]['provider']) {
  const { type, base_url, api_key, extra_headers, qwen_thinking_mode, qwen_thinking_transport } = provider;
  return hash({ type, base_url, api_key, extra_headers, qwen_thinking_mode, qwen_thinking_transport });
}
export function creatorRevision(session: AiCreatorSession): string {
  const { kind, title, language, provider_id, model_override, with_lorebook, locked_fields, current_draft } = session;
  return hash({ kind, title, language, provider_id, model_override, with_lorebook,
    locked_fields: [...new Set(locked_fields)].sort(), current_draft });
}

export function recoverCreatorJobs(db: Database) {
  run(db, `UPDATE creator_jobs SET status = 'interrupted', phase = 'interrupted',
    error_json = ?, reasoning = '', result_json = NULL, input_json = NULL, snapshot_json = NULL, updated_at = ?
    WHERE status IN ${activeStatuses}`,
  JSON.stringify({ code: 'CREATOR_JOB_INTERRUPTED', message: 'Server stopped before this task finished; submit a new task to retry.' }), stamp());
  // Keep idempotency tombstones, but discard old private progress. Never replay paid work.
  run(db, `UPDATE creator_jobs SET reasoning = '' WHERE updated_at < ?`, new Date(Date.now() - 7 * 86400_000).toISOString());
}

type Work = {
  id: string; sessionId: string; controller: AbortController;
  queueTimer?: ReturnType<typeof setTimeout>;
  scope: ReturnType<typeof AsyncLocalStorage.snapshot>;
};
type Dependencies = {
  db: Database; repos: Repositories; adapters: ReturnType<typeof createAdapters>; active: ActiveCreatorStreams;
  quiescing?: () => boolean; maxConcurrent?: number; maxQueued?: number; queueTimeoutMs?: number;
  timeouts?: Parameters<typeof createCreatorTimeout>[1]; diagnostics?: DiagnosticsService;
};
export function createCreatorJobRunner({ db, repos, adapters, active, quiescing = () => false,
  maxConcurrent = 2, maxQueued = 20, queueTimeoutMs = 15 * 60_000, timeouts, diagnostics }: Dependencies) {
  const waiting: Work[] = [];
  const running = new Map<string, Work>();
  const promises = new Set<Promise<void>>();
  let closed = false;
  // Some legacy tests intentionally bootstrap only the original tables.
  const available = Boolean(one(db, "SELECT 1 FROM sqlite_master WHERE name = 'creator_jobs'"));
  if (available) recoverCreatorJobs(db);
  const session = (id: string) => requireFound(repos.aiCreator.get(id), 'Creator session');
  function row(sessionId: string, id: string) {
    session(sessionId); // ALWAYS enforce cloud ownership, even for terminal jobs.
    return requireFound(one(db, 'SELECT * FROM creator_jobs WHERE id = ? AND session_id = ?', id, sessionId), 'Creator job');
  }
  function view(value: Row, current = session(String(value.session_id))): CreatorJob {
    return creatorJobSchema.parse({ ...value, applied: value.applied === 1,
      error: value.error_json ? JSON.parse(String(value.error_json)) : null,
      result: value.result_json ? JSON.parse(String(value.result_json)) : null,
      current_revision: creatorRevision(current) });
  }
  function update(id: string, fields: Record<string, string | number | null>) {
    const data = { ...fields, updated_at: stamp() };
    run(db, `UPDATE creator_jobs SET ${Object.keys(data).map((key) => key + ' = ?').join(', ')} WHERE id = ?`, ...Object.values(data), id);
  }
  function release(work: Work) {
    clearTimeout(work.queueTimer);
    if (active.get(work.sessionId) === work.controller) active.delete(work.sessionId);
  }
  function saveDiscussion(value: Row, current: AiCreatorSession, text: string, snapshot: CreatorDraft | null, changed: CreatorLockableField[], draft: CreatorDraft) {
    if (value.history_saved === 1) return;
    const input = JSON.parse(String(value.input_json)) as CreatorJobInput;
    requireFound(repos.aiCreator.append(current.id, { id: String(value.id) + '_user', content: input.content }, {
      id: String(value.id) + '_assistant', content: text, draft_snapshot: snapshot, changed_fields: changed,
    }, draft), 'Creator session');
    update(String(value.id), { history_saved: 1 });
  }
  function finishCancelled(work: Work, text: string) {
    transaction(db, () => {
      const value = row(work.sessionId, work.id);
      if (!['queued', 'running', 'cancelling'].includes(String(value.status))) return;
      const current = session(work.sessionId);
      if (value.status !== 'queued') saveDiscussion(value, current, text, null, [], current.current_draft);
      update(work.id, { status: 'cancelled', phase: 'cancelled', text, reasoning: '', result_json: null,
        error_json: JSON.stringify({ code: 'CREATOR_JOB_CANCELLED', message: 'Task cancelled; the draft was not changed.' }),
        input_json: null, snapshot_json: null });
    });
  }
  async function execute(work: Work) {
    const { controller } = work;
    let text = '';
    let reasoning = '';
    let phase = 'thinking';
    let lastCheckpoint = 0;
    let finished = false;
    let preflightError: { code: string; message: string } | undefined;
    const deadline = createCreatorTimeout(controller.signal, timeouts);
    const checkpoint = (force = false) => {
      if (closed || finished || (deadline.signal.aborted && !controller.signal.aborted)) return;
      if (!force && Date.now() - lastCheckpoint < 250) return;
      update(work.id, { text, reasoning, phase });
      lastCheckpoint = Date.now();
    };
    const emit = async <K extends keyof AiCreatorSseEvents>(event: K, data: AiCreatorSseEvents[K]) => {
      if (closed || finished || deadline.signal.aborted) return;
      if (event === 'delta') { text = (text + (data as AiCreatorSseEvents['delta']).text).slice(0, creatorJobTextLimit); phase = 'discussion'; }
      if (event === 'reasoning') reasoning = (reasoning + (data as AiCreatorSseEvents['reasoning']).text).slice(0, creatorJobTextLimit);
      if (event === 'draft_updating') phase = 'draft';
      checkpoint(event === 'draft_updating');
    };
    try {
      update(work.id, { status: 'running', phase });
      const value = row(work.sessionId, work.id);
      const snapshot = JSON.parse(String(value.snapshot_json)) as AiCreatorSession;
      const input = JSON.parse(String(value.input_json)) as CreatorJobInput;
      const provider = repos.providers.get(String(value.provider_id));
      if (!provider) {
        preflightError = { code: 'PROVIDER_REMOVED', message: '所选模型服务已删除，请重新选择服务并新建任务。' };
        throw new Error(preflightError.code);
      }
      if (providerSignature(provider) !== value.provider_signature) {
        preflightError = { code: 'PROVIDER_CHANGED', message: '模型服务配置在任务接受后发生变化，尚未调用模型；请新建任务重试。' };
        throw new Error(preflightError.code);
      }
      const result = await deadline.wait(coCreate({
        adapter: adapters[provider.type], provider, model: String(value.model), session: snapshot,
        history: repos.aiCreator.history(work.sessionId, 16), input: input.content, controller,
        signal: deadline.signal, emit, onProgress: deadline.progress,
      }));
      if (closed) return;
      if (controller.signal.aborted) { finishCancelled(work, text); return; }
      deadline.signal.throwIfAborted();
      text = result.content.slice(0, creatorJobTextLimit);
      transaction(db, () => {
        const latest = row(work.sessionId, work.id);
        if (latest.status !== 'running' || controller.signal.aborted || closed) return;
        const current = session(work.sessionId);
        const merged = result.patch ? mergeDraftPatch(snapshot.current_draft, result.patch, snapshot.locked_fields, snapshot.with_lorebook)
          : { draft: snapshot.current_draft, changedFields: [] };
        const conflict = Boolean(result.patch) && creatorRevision(current) !== String(value.base_revision);
        const draft = result.patch && !conflict ? merged.draft : current.current_draft;
        saveDiscussion(latest, current, text, result.patch && !conflict && !result.warning ? draft : null,
          conflict ? [] : merged.changedFields, draft);
        update(work.id, { status: conflict ? 'conflict' : 'completed', phase: conflict ? 'conflict' : 'completed',
          text, reasoning, warning: result.warning ?? null, error_json: null,
          result_json: result.patch ? JSON.stringify(merged) : null, applied: result.patch && !conflict ? 1 : 0,
          input_json: null, snapshot_json: null });
      });
    } catch (error) {
      if (closed) return;
      if (controller.signal.aborted) { finishCancelled(work, text); return; }
      transaction(db, () => {
        const value = row(work.sessionId, work.id);
        if (value.status !== 'running') return;
        const current = session(work.sessionId);
        if (text.trim()) saveDiscussion(value, current, text, null, [], current.current_draft);
        const code = deadline.kind ? 'AI_ASSIST_TIMEOUT' : preflightError?.code ?? 'AI_ASSIST_UPSTREAM';
        const message = deadline.kind ? (deadline.kind === 'total' ? '本轮生成达到 600 秒总时限' : deadline.kind === 'initial'
          ? '等待模型首个有效输出超过 120 秒' : '模型连续 120 秒没有新输出') + '，已停止任务；已输出的讨论保留在历史中，草案未修改'
          : preflightError?.message ?? '草案生成失败，请检查所选模型服务后重试。';
        // Never persist arbitrary upstream errors (may contain credentials or raw structured output).
        update(work.id, { status: 'failed', phase: 'failed', text, reasoning: '', result_json: null,
          error_json: JSON.stringify({ code, message }), input_json: null, snapshot_json: null });
        diagnostics?.recordEvent({ level: 'error', source: 'server_background', code, message,
          context: { job_id: work.id, session_id: work.sessionId, ...(deadline.kind && { timeout_kind: deadline.kind }) } });
      });
    } finally {
      finished = true;
      deadline.dispose();
      running.delete(work.id);
      release(work);
      pump();
    }
  }
  function pump() {
    while (!closed && waiting.length && running.size < maxConcurrent) {
      const work = waiting.shift()!;
      clearTimeout(work.queueTimer);
      running.set(work.id, work);
      // The whole execution (including repository append) runs in the captured cloud owner scope.
      const promise = work.scope(() => execute(work));
      promises.add(promise);
      void promise.finally(() => promises.delete(promise)).catch(() => {});
    }
  }
  function submit(sessionId: string, input: CreatorJobInput) {
    const accepted = transaction(db, () => {
      const previous = session(sessionId);
      const { request_id, content, current_draft, ...fields } = input;
      const validated = current_draft === undefined ? undefined : previous.kind === 'character'
        ? parse(creatorCharacterDraftSchema.strict(), current_draft) : parse(creatorLorebookDraftSchema.strict(), current_draft);
      const normalized = { ...fields, ...(validated !== undefined && { current_draft: validated }), content };
      const inputHash = hash(normalized);
      const existing = one(db, 'SELECT * FROM creator_jobs WHERE session_id = ? AND request_id = ?', sessionId, request_id);
      if (existing) {
        if (existing.input_hash !== inputHash) throw new ApiError(409, 'CREATOR_JOB_REQUEST_CONFLICT', 'This request ID was already used with different input.');
        return { job: view(existing, previous), replay: true };
      }
      if (closed || quiescing()) throw new ApiError(409, 'RESTORE_BUSY', 'The server is stopping or restoring a backup.');
      if (active.has(sessionId) || one(db, `SELECT id FROM creator_jobs WHERE session_id = ? AND status IN ${activeStatuses}`, sessionId)
        || repos.imageJobs.findActiveByDedupeKey('creator:' + sessionId)) {
        throw new ApiError(409, 'CREATOR_STREAM_ACTIVE', 'Wait for the current creator task to finish.');
      }
      if (running.size >= maxConcurrent && waiting.length >= maxQueued) throw new ApiError(429, 'CREATOR_JOB_QUEUE_FULL', 'The creator task queue is full.');
      const snapshot = { ...previous, ...fields, ...(validated !== undefined && { current_draft: validated }) } as AiCreatorSession;
      const provider = snapshot.provider_id ? requireFound(repos.providers.get(snapshot.provider_id), 'Provider') : repos.providers.getDefault();
      const model = snapshot.model_override || provider?.default_model;
      if (!provider || !model) throw new ApiError(409, 'PROVIDER_REQUIRED', 'Configure a provider and model first.');
      const id = nanoid();
      const now = stamp();
      run(db, `INSERT INTO creator_jobs (id, session_id, request_id, input_hash, input_json, snapshot_json,
        provider_id, provider_signature, model, base_revision, status, phase, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'queued', ?, ?)`,
      id, sessionId, request_id, inputHash, JSON.stringify({ ...normalized, request_id }), JSON.stringify(snapshot),
      provider.id, providerSignature(provider), model, creatorRevision(snapshot), now, now);
      // New work reopens even a previously saved workshop. Replays do not touch it.
      repos.aiCreator.update(sessionId, { status: 'draft' }); // Never overwrite delayed draft/settings edits.
      return { job: view(row(sessionId, id)), replay: false };
    });
    if (!accepted.replay) {
      const work: Work = { id: accepted.job.id, sessionId, controller: new AbortController(), scope: AsyncLocalStorage.snapshot() };
      active.set(sessionId, work.controller);
      work.controller.signal.addEventListener('abort', () => work.scope(() => {
        if (closed) return;
        const index = waiting.findIndex((item) => item.id === work.id);
        if (index >= 0) {
          waiting.splice(index, 1);
          finishCancelled(work, '');
          release(work);
        } else if (running.has(work.id)) update(work.id, { status: 'cancelling', phase: 'cancelling' });
      }), { once: true });
      work.queueTimer = setTimeout(() => work.scope(() => {
        if (closed) return;
        const index = waiting.findIndex((item) => item.id === work.id);
        if (index < 0) return;
        waiting.splice(index, 1);
        const error = { code: 'CREATOR_JOB_QUEUE_TIMEOUT', message: '任务排队超过 15 分钟，尚未调用模型；请稍后新建任务重试。' };
        update(work.id, { status: 'failed', phase: 'failed', error_json: JSON.stringify(error),
          input_json: null, snapshot_json: null, reasoning: '', result_json: null });
        diagnostics?.recordEvent({ level: 'error', source: 'server_background', ...error,
          context: { job_id: work.id, session_id: work.sessionId } });
        release(work);
      }), queueTimeoutMs);
      work.queueTimer.unref();
      waiting.push(work);
      // Work is detached from the HTTP request. No request/disconnect signal is retained.
      pump();
    }
    return accepted;
  }
  return {
    submit,
    get: (sessionId: string, id: string) => view(row(sessionId, id)),
    latest(sessionId: string) {
      const current = session(sessionId);
      const latest = one(db, 'SELECT * FROM creator_jobs WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', sessionId);
      return latest ? view(latest, current) : null;
    },
    hasSession: (sessionId: string) => [...waiting, ...running.values()].some((work) => work.sessionId === sessionId),
    get activeCount() { return waiting.length + running.size; },
    cancel(sessionId: string, id: string) {
      const value = row(sessionId, id);
      if (['queued', 'running', 'cancelling'].includes(String(value.status))) {
        const work = waiting.find((item) => item.id === id) ?? running.get(id);
        work?.controller.abort('USER_CANCELLED');
      }
      return view(row(sessionId, id));
    },
    apply(sessionId: string, id: string, expectedRevision: string) {
      return transaction(db, () => {
        const value = row(sessionId, id);
        const current = session(sessionId);
        if (value.applied === 1) return view(value, current); // Idempotent; never append a second pair of turns.
        if (value.status !== 'conflict' || !value.result_json) throw new ApiError(409, 'CREATOR_JOB_NOT_APPLICABLE', 'This task has no candidate to adopt.');
        if (creatorRevision(current) !== expectedRevision) throw new ApiError(409, 'CREATOR_REVISION_CONFLICT', 'The draft changed; review it before adopting the candidate.', { current_revision: creatorRevision(current) });
        if (active.has(sessionId)) throw new ApiError(409, 'CREATOR_STREAM_ACTIVE', 'Wait for the current creator task to finish.');
        const candidate = JSON.parse(String(value.result_json)) as NonNullable<CreatorJob['result']>;
        const draft = structuredClone(current.current_draft);
        const changed: CreatorLockableField[] = [];
        for (const field of creatorLockableFieldSchema.options) {
          if (!candidate.changedFields.includes(field) || current.locked_fields.includes(field)) continue;
          if (field === 'lore_entries' && 'entries' in draft && 'entries' in candidate.draft) {
            if (!isDeepStrictEqual(draft.entries, candidate.draft.entries)) { draft.entries = candidate.draft.entries; changed.push(field); }
          } else if (!('entries' in draft) && !('entries' in candidate.draft) && (field !== 'lore_entries' || current.with_lorebook)) {
            if (!isDeepStrictEqual(draft[field], candidate.draft[field])) { Object.assign(draft, { [field]: candidate.draft[field] }); changed.push(field); }
          }
        }
        repos.aiCreator.update(sessionId, { current_draft: draft });
        // Update the already appended assistant turn rather than append/rebill/reapply.
        run(db, 'UPDATE ai_creator_turns SET draft_snapshot_json = ?, changed_fields_json = ? WHERE id = ? AND session_id = ?',
          JSON.stringify(draft), JSON.stringify(changed), id + '_assistant', sessionId);
        update(id, { status: 'completed', phase: 'completed', applied: 1 });
        return view(row(sessionId, id));
      });
    },
    recover() { if (!closed && available) recoverCreatorJobs(db); },
    shutdown() {
      if (!closed) {
        closed = true; // Fence every emit/late result before aborting or closing SQLite.
        if (available) recoverCreatorJobs(db);
        for (const work of [...waiting, ...running.values()]) { work.controller.abort('SERVER_SHUTDOWN'); release(work); }
        waiting.length = 0;
      }
      return Promise.allSettled([...promises]).then(() => undefined);
    },
  };
}
export type CreatorJobRunner = ReturnType<typeof createCreatorJobRunner>;
