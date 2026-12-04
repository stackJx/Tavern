// @vitest-environment happy-dom
import { act } from 'react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AiCreatorTurnStreamInput, CreatorJob, CreatorJobInput } from '@tavern/shared';
import { aiCreatorApi } from '../api/ai-creator';
import { ApiError } from '../api/client';
import { creatorJobActive, useCreatorJob } from '../components/ai-assist/use-creator-job';
import { useDom } from './dom-fixture';

vi.mock('../api/ai-creator', () => ({ aiCreatorApi: {
  submitJob: vi.fn(), latestJob: vi.fn(), getJob: vi.fn(), cancelJob: vi.fn(), applyJob: vi.fn(),
} }));

const dom = useDom();
const render = (node: ReactNode) => act(async () => { await dom.render(node); });
const storageKey = 'tavern:creator-submit:workshop';
const requestId = '11111111-1111-4111-8111-111111111111';
const input: AiCreatorTurnStreamInput = { content: '请写初稿', current_draft: { name: '原始草案' },
  locked_fields: ['name'], provider_id: 'provider-one', model_override: 'test-model' };
const job: CreatorJob = {
  id: 'job-one', session_id: 'workshop', request_id: requestId, status: 'running', phase: 'generating',
  text: '', reasoning: '', warning: null, error: null, result: null, applied: false,
  base_revision: 'a'.repeat(64), current_revision: 'a'.repeat(64),
  created_at: '2026-12-03T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
};
let current: ReturnType<typeof useCreatorJob>;
const onSettled = vi.fn(async (_job: CreatorJob, _signal: AbortSignal) => {});
function Harness({ id = 'workshop' }: { id?: string }) {
  current = useCreatorJob(id, onSettled);
  return <output>{current.job?.status ?? 'no-job'}</output>;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  sessionStorage.clear();
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(requestId);
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(null);
  vi.mocked(aiCreatorApi.submitJob).mockResolvedValue(job);
  vi.mocked(aiCreatorApi.cancelJob).mockResolvedValue({ ...job, status: 'cancelling' });
  vi.mocked(aiCreatorApi.applyJob).mockResolvedValue({ ...job, status: 'completed', applied: true });
});
afterEach(async () => {
  await render(null);
  vi.useRealTimers(); vi.restoreAllMocks(); sessionStorage.clear();
});

test('accepts asynchronously, polls active work every 1500ms, and settles a completed job only once', async () => {
  const acceptance = deferred<CreatorJob>();
  vi.mocked(aiCreatorApi.submitJob).mockReturnValue(acceptance.promise);
  await render(<Harness />);
  expect(current.checking).toBe(false);
  let submitting!: Promise<CreatorJob | undefined>;
  await act(() => { submitting = current.submit(input); });
  expect(current.submitting).toBe(true);
  expect(aiCreatorApi.submitJob).toHaveBeenCalledWith('workshop', { ...input, request_id: requestId });
  expect(JSON.parse(sessionStorage.getItem(storageKey)!)).toEqual({ sessionId: 'workshop', payload: { ...input, request_id: requestId } });
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await act(async () => { acceptance.resolve(job); await submitting; });
  expect(current.active).toBe(true);
  expect(current.submitting).toBe(false);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  expect(aiCreatorApi.latestJob).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1499));
  expect(aiCreatorApi.latestJob).toHaveBeenCalledTimes(2);
  const completed: CreatorJob = { ...job, status: 'completed', applied: true };
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(completed);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(current.active).toBe(false);
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(completed, expect.any(AbortSignal));
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(aiCreatorApi.latestJob).toHaveBeenCalledTimes(3);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(onSettled).toHaveBeenCalledTimes(1);
});

test('aborts only status polling on unmount, not acceptance or the background job', async () => {
  const acceptance = deferred<CreatorJob>();
  vi.mocked(aiCreatorApi.submitJob).mockReturnValue(acceptance.promise);
  await render(<Harness />);
  const signal = vi.mocked(aiCreatorApi.latestJob).mock.calls[0]![1]!;
  let submitting!: Promise<CreatorJob | undefined>;
  await act(() => { submitting = current.submit(input); });
  await render(null);
  expect(signal.aborted).toBe(true);
  expect(aiCreatorApi.submitJob).toHaveBeenCalledWith('workshop', { ...input, request_id: requestId });
  expect(aiCreatorApi.cancelJob).not.toHaveBeenCalled();
  await act(async () => { acceptance.resolve(job); await submitting; });
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  const calls = vi.mocked(aiCreatorApi.latestJob).mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(aiCreatorApi.latestJob).toHaveBeenCalledTimes(calls);
  expect(onSettled).not.toHaveBeenCalled();
});

test('restores ambiguous submission after remount and retries only explicitly with the identical payload', async () => {
  vi.mocked(aiCreatorApi.submitJob).mockRejectedValueOnce(new TypeError('Load failed'));
  await render(<Harness />);
  await act(async () => { await expect(current.submit(input)).rejects.toThrow('Load failed'); });
  const payload = vi.mocked(aiCreatorApi.submitJob).mock.calls[0]![1];
  expect(current.uncertain).toBe(true);
  await render(null);
  await render(<Harness />);
  expect(current.uncertain).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(aiCreatorApi.submitJob).toHaveBeenCalledTimes(1);
  expect(onSettled).not.toHaveBeenCalled();
  expect(JSON.parse(sessionStorage.getItem(storageKey)!).payload).toEqual(payload);
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await act(async () => { await current.retry(); });
  expect(aiCreatorApi.submitJob).toHaveBeenCalledTimes(2);
  expect(vi.mocked(aiCreatorApi.submitJob).mock.calls[1]).toEqual(['workshop', payload]);
  expect(crypto.randomUUID).toHaveBeenCalledTimes(1);
  expect(current.uncertain).toBe(false);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
});

test('a late acceptance from an unmounted view cannot erase a newer ambiguous request', async () => {
  const acceptance = deferred<CreatorJob>();
  const newerRequestId = '22222222-2222-4222-8222-222222222222';
  vi.mocked(crypto.randomUUID).mockReturnValueOnce(requestId).mockReturnValueOnce(newerRequestId);
  vi.mocked(aiCreatorApi.submitJob).mockReturnValueOnce(acceptance.promise);
  await render(<Harness />);
  let oldSubmission!: Promise<CreatorJob | undefined>;
  await act(() => { oldSubmission = current.submit(input); });
  await render(null);
  // The reopened view observes completion of the accepted first request while its original HTTP response is delayed.
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, status: 'completed', applied: true });
  await render(<Harness />);
  expect(current.uncertain).toBe(false);
  vi.mocked(aiCreatorApi.submitJob).mockRejectedValueOnce(new TypeError('offline again'));
  await act(async () => { await expect(current.submit({ ...input, content: '第二轮' })).rejects.toThrow('offline again'); });
  const newer = JSON.parse(sessionStorage.getItem(storageKey)!);
  expect(newer.payload.request_id).toBe(newerRequestId);
  await act(async () => { acceptance.resolve(job); await oldSubmission; });
  expect(current.uncertain).toBe(true);
  expect(JSON.parse(sessionStorage.getItem(storageKey)!)).toEqual(newer);
});

test('reconciles an ambiguous acceptance by request id without another POST', async () => {
  const payload: CreatorJobInput = { ...input, request_id: requestId };
  sessionStorage.setItem(storageKey, JSON.stringify({ sessionId: 'workshop', payload }));
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await render(<Harness />);
  expect(current.active).toBe(true);
  expect(current.uncertain).toBe(false);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  expect(aiCreatorApi.submitJob).not.toHaveBeenCalled();
});

test('does not treat a failed status lookup as completion and retries reads after 5000ms', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await render(<Harness />);
  vi.mocked(aiCreatorApi.latestJob).mockRejectedValueOnce(new TypeError('offline'));
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(current.job).toEqual(job);
  expect(current.active).toBe(true);
  expect(current.notice).toContain('暂时无法查询任务');
  expect(onSettled).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(4999));
  expect(aiCreatorApi.latestJob).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(aiCreatorApi.latestJob).toHaveBeenCalledTimes(3);
  expect(current.notice).toBe('');
  expect(aiCreatorApi.submitJob).not.toHaveBeenCalled();
});

test('does not clear pending uncertainty for an unrelated terminal job', async () => {
  const payload: CreatorJobInput = { ...input, request_id: requestId };
  sessionStorage.setItem(storageKey, JSON.stringify({ sessionId: 'workshop', payload }));
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, request_id: 'other-request', status: 'completed' });
  await render(<Harness />);
  expect(current.uncertain).toBe(true);
  expect(JSON.parse(sessionStorage.getItem(storageKey)!).payload).toEqual(payload);
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(aiCreatorApi.latestJob).toHaveBeenCalledTimes(2);
  expect(aiCreatorApi.submitJob).not.toHaveBeenCalled();
});

test('retries failed terminal synchronization without declaring the view ready', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, status: 'completed', applied: true });
  onSettled.mockRejectedValueOnce(new TypeError('session hydration offline'));
  await render(<Harness />);
  expect(current.checking).toBe(true);
  expect(current.notice).toContain('暂时无法查询任务');
  expect(onSettled).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(onSettled).toHaveBeenCalledTimes(2);
  expect(current.checking).toBe(false);
  expect(current.notice).toBe('');
});

test('aborts terminal hydration on unmount without cancelling the job', async () => {
  const hydration = deferred<void>();
  onSettled.mockReturnValueOnce(hydration.promise);
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, status: 'completed', applied: true });
  await render(<Harness />);
  const signal = onSettled.mock.calls[0]![1];
  expect(signal.aborted).toBe(false);
  await render(null);
  expect(signal.aborted).toBe(true);
  await act(async () => { hydration.resolve(); await hydration.promise; });
  expect(aiCreatorApi.cancelJob).not.toHaveBeenCalled();
});

test('ignores a stale status response after changing sessions', async () => {
  const stale = deferred<CreatorJob | null>();
  vi.mocked(aiCreatorApi.latestJob).mockReturnValueOnce(stale.promise);
  await render(<Harness />);
  const signal = vi.mocked(aiCreatorApi.latestJob).mock.calls[0]![1]!;
  const other: CreatorJob = { ...job, id: 'job-two', session_id: 'other-workshop' };
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(other);
  await render(<Harness id="other-workshop" />);
  expect(signal.aborted).toBe(true);
  await act(async () => { stale.resolve(job); await stale.promise; });
  expect(current.job).toEqual(other);
  expect(onSettled).not.toHaveBeenCalled();
});

test('keeps initial status unknown on network failure until a successful lookup', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockRejectedValueOnce(new TypeError('offline'));
  await render(<Harness />);
  expect(current.checking).toBe(true);
  expect(onSettled).not.toHaveBeenCalled();
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(current.checking).toBe(false);
  expect(current.active).toBe(true);
});

test('blocks while terminal result synchronization is outstanding', async () => {
  const synchronization = deferred<void>();
  onSettled.mockReturnValueOnce(synchronization.promise);
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, status: 'completed', applied: true });
  await render(<Harness />);
  expect(current.checking).toBe(true);
  await act(async () => { synchronization.resolve(); await synchronization.promise; });
  expect(current.checking).toBe(false);
  expect(onSettled).toHaveBeenCalledTimes(1);
});

test.each([400, 409, 422])('clears pending submission on definite HTTP %s rejection', async (status) => {
  vi.mocked(aiCreatorApi.submitJob).mockRejectedValue(new ApiError('rejected', 'BAD_REQUEST', status));
  await render(<Harness />);
  await act(async () => { await expect(current.submit(input)).rejects.toThrow('rejected'); });
  expect(current.uncertain).toBe(false);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
});

test.each([408, 500, 503])('retains the exact pending request on ambiguous HTTP %s failure', async (status) => {
  vi.mocked(aiCreatorApi.submitJob).mockRejectedValue(new ApiError('unconfirmed', 'REQUEST_FAILED', status));
  await render(<Harness />);
  await act(async () => { await expect(current.submit(input)).rejects.toThrow('unconfirmed'); });
  expect(current.uncertain).toBe(true);
  expect(JSON.parse(sessionStorage.getItem(storageKey)!).payload).toEqual({ ...input, request_id: requestId });
});

test('cancels only explicitly and applies a candidate with the supplied fresh revision', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await render(<Harness />);
  expect(aiCreatorApi.cancelJob).not.toHaveBeenCalled();
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, status: 'cancelling' });
  await act(async () => { await current.cancel(); });
  expect(aiCreatorApi.cancelJob).toHaveBeenCalledExactlyOnceWith('workshop', job.id);
  const conflict: CreatorJob = { ...job, status: 'conflict' };
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(conflict);
  await act(async () => { current.refresh(); });
  const freshRevision = 'b'.repeat(64);
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, status: 'completed', applied: true });
  await act(async () => { await current.applyCandidate(freshRevision); });
  expect(aiCreatorApi.applyJob).toHaveBeenCalledExactlyOnceWith('workshop', job.id, freshRevision);
});

test.each(['queued', 'running', 'cancelling', 'completed', 'conflict', 'failed', 'cancelled', 'interrupted'] as const)(
  'classifies %s without conflating terminal outcomes with active work', (status) => {
    expect(creatorJobActive({ ...job, status })).toBe(['queued', 'running', 'cancelling'].includes(status));
  },
);
