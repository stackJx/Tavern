import type { CreatorJob, CreatorJobInput, AiCreatorTurnStreamInput } from '@tavern/shared';
import { useEffect, useRef, useState } from 'react';
import { aiCreatorApi } from '../../api/ai-creator';
import { ApiError } from '../../api/client';

export const creatorJobActive = (job?: CreatorJob | null) => Boolean(job && ['queued', 'running', 'cancelling'].includes(job.status));
type Pending = { sessionId: string; payload: CreatorJobInput };
const key = (id: string) => 'tavern:creator-submit:' + id;
// Session-local, no credentials. Retain the exact payload only while an HTTP acceptance is uncertain.
function load(id: string): Pending | undefined {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(key(id)) ?? 'null');
    return parsed?.sessionId === id && typeof parsed.payload?.request_id === 'string' ? parsed : undefined;
  } catch { return undefined; }
}
function store(id: string, pending?: Pending) {
  try {
    if (pending) sessionStorage.setItem(key(id), JSON.stringify(pending));
    else sessionStorage.removeItem(key(id));
  } catch { /* Memory retention still protects retries in the current view. */ }
}

function clearPending(id: string, requestId: string) {
  if (load(id)?.payload.request_id === requestId) store(id);
}

export function useCreatorJob(sessionId: string | undefined, onSettled: (job: CreatorJob, signal: AbortSignal) => Promise<void>) {
  const [job, setJob] = useState<CreatorJob | null>(null);
  const [loadedId, setLoadedId] = useState<string>();
  const [pending, setPending] = useState<Pending>();
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [acknowledged, setAcknowledged] = useState('');
  const [revision, setRevision] = useState(0);
  const idRef = useRef(sessionId);
  idRef.current = sessionId;
  const settled = useRef('');
  const callback = useRef(onSettled);
  callback.current = onSettled;
  const mounted = useRef(true);
  const pendingRef = useRef<Pending | undefined>(undefined);
  const submitLock = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    setJob(null);
    setLoadedId(undefined);
    setAcknowledged('');
    setSyncing(false);
    settled.current = '';
    const saved = sessionId ? load(sessionId) : undefined;
    pendingRef.current = saved;
    setPending(saved);
    setNotice(saved ? '上次提交结果待确认；不会自动重复生成。' : '');
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    const id = sessionId;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    const valid = () => !controller.signal.aborted && idRef.current === id;
    async function poll() {
      if (inFlight || !valid()) return;
      inFlight = true;
      clearTimeout(timer);
      let again = false;
      let delay = 1500;
      try {
        const latest = await aiCreatorApi.latestJob(id, controller.signal);
        if (!valid()) return;
        setJob(latest);
        if (latest && pendingRef.current?.sessionId === id && latest.request_id === pendingRef.current.payload.request_id) {
          clearPending(id, latest.request_id);
          setAcknowledged(latest.request_id);
          pendingRef.current = undefined;
          setPending(undefined);
        }
        again = creatorJobActive(latest) || Boolean(pendingRef.current);
        if (latest && !creatorJobActive(latest)) {
          const version = latest.id + ':' + latest.status + ':' + latest.applied;
          if (settled.current !== version) {
            setSyncing(true);
            await callback.current(latest, controller.signal);
            if (!valid()) return;
            settled.current = version;
            setSyncing(false);
          }
        }
        setLoadedId(id);
        setNotice(pendingRef.current ? '提交结果待确认；可重试确认同一任务，不会自动重新生成。' : '');
      } catch {
        if (!valid()) return;
        again = true;
        delay = 5000;
        setNotice('暂时无法查询任务，后台不会因页面断线而停止；恢复连接后会继续同步。');
      } finally {
        inFlight = false;
        if (again && valid()) timer = setTimeout(() => { void poll(); }, delay);
      }
    }
    const wake = () => { if (document.visibilityState !== 'hidden') void poll(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    void poll();
    return () => {
      controller.abort(); clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
    };
  }, [sessionId, revision]);

  async function submit(input?: AiCreatorTurnStreamInput) {
    const id = idRef.current;
    if (!id || submitLock.current) return;
    const existing = pendingRef.current?.sessionId === id ? pendingRef.current : undefined;
    if (!existing && !input) return;
    const request: Pending = existing ?? { sessionId: id, payload: { ...input!, request_id: crypto.randomUUID() } };
    pendingRef.current = request;
    store(id, request);
    setPending(request);
    submitLock.current = true;
    setSubmitting(true);
    try {
      // Deliberately not tied to component lifetime: HTTP acceptance must not cancel execution.
      const accepted = await aiCreatorApi.submitJob(id, request.payload);
      clearPending(id, request.payload.request_id);
      if (!mounted.current || idRef.current !== id) return accepted;
      setAcknowledged(request.payload.request_id);
      pendingRef.current = undefined;
      setPending(undefined);
      setJob(accepted);
      setNotice('');
      setRevision(value => value + 1);
      return accepted;
    } catch (error) {
      const rejected = error instanceof ApiError && error.status !== undefined && error.status >= 400
        && error.status < 500 && error.status !== 408;
      if (rejected) clearPending(id, request.payload.request_id);
      if (mounted.current && idRef.current === id) {
        if (rejected) { pendingRef.current = undefined; setPending(undefined); }
        setNotice(rejected ? (error as Error).message : '提交结果待确认，请重试确认同一任务；不要另建任务重复生成。');
        setRevision(value => value + 1);
      }
      throw error;
    } finally {
      submitLock.current = false;
      if (mounted.current) setSubmitting(false);
    }
  }
  async function cancel() {
    if (!sessionId || !job || !creatorJobActive(job)) return;
    const updated = await aiCreatorApi.cancelJob(sessionId, job.id);
    if (mounted.current && idRef.current === sessionId) { setJob(updated); setRevision(value => value + 1); }
  }
  async function applyCandidate(expectedRevision?: string) {
    if (!sessionId || !job) return;
    try {
      const updated = await aiCreatorApi.applyJob(sessionId, job.id, expectedRevision ?? job.current_revision);
      if (mounted.current && idRef.current === sessionId) { setJob(updated); setRevision(value => value + 1); }
    } catch (error) { setRevision(value => value + 1); throw error; }
  }
  return { job, active: creatorJobActive(job), checking: Boolean(sessionId && loadedId !== sessionId) || syncing,
    submitting, acknowledged, uncertain: pending?.sessionId === sessionId && Boolean(pending), notice, submit,
    retry: () => submit(), cancel, applyCandidate, refresh: () => setRevision(value => value + 1) };
}
