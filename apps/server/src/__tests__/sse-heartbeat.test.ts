import { afterEach, expect, test, vi } from 'vitest';
import { startSseHeartbeat } from '../core/sse-heartbeat.js';

afterEach(() => vi.useRealTimers());

test('sends periodic heartbeats and stops on completion or abort', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const write = vi.fn(async () => {});
  const stop = startSseHeartbeat(write, controller.signal);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(write).toHaveBeenCalledTimes(1);
  controller.abort();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(write).toHaveBeenCalledTimes(1);
  stop();
  expect(vi.getTimerCount()).toBe(0);
  const stopCompleted = startSseHeartbeat(write, new AbortController().signal);
  stopCompleted();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(write).toHaveBeenCalledTimes(1);
});

test('does not queue writes for slow readers and stops after a failed write', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<void>();
  const write = vi.fn(() => pending.promise);
  startSseHeartbeat(write, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(write).toHaveBeenCalledTimes(1);
  pending.reject(new Error('closed'));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(write).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('does not start writes for an already aborted signal', async () => {
  vi.useFakeTimers();
  const write = vi.fn(async () => {});
  startSseHeartbeat(write, AbortSignal.abort());
  await vi.advanceTimersByTimeAsync(30_000);
  expect(write).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
