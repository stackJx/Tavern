export function backgroundWork(onError?: (error: unknown, name?: string) => void) {
  const jobs = new Map<AbortController, Promise<void>>();
  let paused = false;
  return {
    get paused() { return paused; },
    run(work: (signal: AbortSignal) => Promise<void>, name?: string) {
      if (paused) return;
      const controller = new AbortController();
      const job = Promise.resolve().then(async () => {
        if (!controller.signal.aborted) await work(controller.signal);
      }).catch((error) => {
        if (!controller.signal.aborted) {
          try {
            onError?.(error, name);
          } catch { /* error reporter must never prevent job cleanup */ }
        }
      }).finally(() => { jobs.delete(controller); });
      jobs.set(controller, job);
      return job;
    },
    pause() {
      paused = true;
      for (const controller of jobs.keys()) controller.abort();
      return Promise.all([...jobs.values()]);
    },
    resume() { paused = false; },
  };
}
export type BackgroundWork = ReturnType<typeof backgroundWork>;
