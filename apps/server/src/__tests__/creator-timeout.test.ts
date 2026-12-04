import { afterEach, expect, test, vi } from 'vitest';
import { createCreatorTimeout } from '../core/ai-assist/creator-timeout.js';

const durations = { initialMs: 120, idleMs: 120, totalMs: 600 };
afterEach(() => vi.useRealTimers());

test('initial silence has its own deadline and cleans both timers', async () => {
  vi.useFakeTimers();
  const budget = createCreatorTimeout(new AbortController().signal, durations);
  await vi.advanceTimersByTimeAsync(120);
  expect(budget.kind).toBe('initial');
  expect(budget.signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test('active progress outlives the old total budget but cannot exceed the absolute ceiling', async () => {
  vi.useFakeTimers();
  const budget = createCreatorTimeout(new AbortController().signal, durations);
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(100);
    budget.progress();
    expect(budget.signal.aborted).toBe(false);
  }
  await vi.advanceTimersByTimeAsync(100);
  expect(budget.kind).toBe('total');
  expect(vi.getTimerCount()).toBe(0);
  budget.progress();
  expect(vi.getTimerCount()).toBe(0);
});

test('progress refreshes inactivity, not the hard total deadline', async () => {
  vi.useFakeTimers();
  const budget = createCreatorTimeout(new AbortController().signal, durations);
  await vi.advanceTimersByTimeAsync(100);
  budget.progress();
  await vi.advanceTimersByTimeAsync(119);
  expect(budget.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(budget.kind).toBe('idle');
  expect(vi.getTimerCount()).toBe(0);
});

test('cancel and completion clean timers and detach the parent listener', async () => {
  vi.useFakeTimers();
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const budget = createCreatorTimeout(controller.signal, durations);
    if (cancel) controller.abort();
    else budget.dispose();
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    budget.progress();
    await vi.advanceTimersByTimeAsync(1000);
    expect(budget.signal.aborted).toBe(cancel);
    expect(budget.kind).toBeUndefined();
  }
});

test('cancel permits a cooperative flush but bounds an unresponsive adapter with injectable grace', async () => {
  vi.useFakeTimers();
  for (const cooperative of [true, false]) {
    const controller = new AbortController();
    const budget = createCreatorTimeout(controller.signal, { ...durations, cancelGraceMs: 25 });
    const work = Promise.withResolvers<string>();
    let settled = false;
    const result = budget.wait(work.promise).then((text) => text, (error: Error) => error.name).finally(() => { settled = true; });
    controller.abort();
    expect(budget.kind).toBeUndefined();
    expect(vi.getTimerCount()).toBe(1); // only the cancellation grace remains
    await vi.advanceTimersByTimeAsync(24);
    expect(settled).toBe(false);
    if (cooperative) work.resolve('flushed prose');
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe(cooperative ? 'flushed prose' : 'AbortError');
    expect(vi.getTimerCount()).toBe(0);
    work.resolve('late patch');
  }
});

test('timeout bounds a noncooperative upstream and safely ignores a late result', async () => {
  vi.useFakeTimers();
  const budget = createCreatorTimeout(new AbortController().signal, durations);
  const work = Promise.withResolvers<string>();
  const result = budget.wait(work.promise).catch((error: Error) => error.name);
  await vi.advanceTimersByTimeAsync(120);
  expect(await result).toBe('TimeoutError');
  work.resolve('late patch');
  expect(budget.signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
