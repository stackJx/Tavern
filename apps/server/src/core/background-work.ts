export function backgroundWork() {
  const jobs = new Map<AbortController, Promise<void>>();
  let paused = false;
  return {
    get paused() { return paused; },
    run(work: (signal: AbortSignal) => Promise<void>) {
      if (paused) return;
      const controller = new AbortController();
      const job = Promise.resolve().then(async () => {
        if (!controller.signal.aborted) await work(controller.signal);
      }).catch(() => {}).finally(() => { jobs.delete(controller); });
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
