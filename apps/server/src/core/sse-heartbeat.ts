// SSE comments keep otherwise quiet model/repair phases alive without producing UI events.
// Keep at most one write in flight so a slow/disconnected reader cannot grow a timer queue.
export function startSseHeartbeat(write: () => Promise<unknown>, signal: AbortSignal, intervalMs = 10_000) {
  let pending = false;
  const stop = () => {
    clearInterval(timer);
    signal.removeEventListener('abort', stop);
  };
  const timer = setInterval(() => {
    if (pending || signal.aborted) return;
    pending = true;
    void Promise.resolve().then(write).catch(stop).finally(() => { pending = false; });
  }, intervalMs);
  timer.unref?.();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  return stop;
}
