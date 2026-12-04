// Creator-local policy; deliberately independent of provider/output-token contracts.
export const creatorTimeoutDefaults = { initialMs: 120_000, idleMs: 120_000, totalMs: 600_000, cancelGraceMs: 500 } as const;
export type CreatorTimeoutKind = 'initial' | 'idle' | 'total';

export function createCreatorTimeout(cancel: AbortSignal, durations: {
  initialMs: number; idleMs: number; totalMs: number; cancelGraceMs?: number;
} = creatorTimeoutDefaults) {
  const cancelGraceMs = durations.cancelGraceMs ?? creatorTimeoutDefaults.cancelGraceMs;
  for (const value of Object.values({ ...durations, cancelGraceMs })) {
    if (!Number.isFinite(value) || value <= 0 || value > 2_147_483_647) throw new RangeError('Invalid creator timeout duration');
  }
  const controller = new AbortController();
  let kind: CreatorTimeoutKind | undefined;
  let disposed = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let total: ReturnType<typeof setTimeout> | undefined;
  const dispose = () => {
    disposed = true;
    clearTimeout(idle);
    clearTimeout(total);
    cancel.removeEventListener('abort', onCancel);
  };
  const expire = (reason: CreatorTimeoutKind) => {
    kind = reason;
    dispose();
    controller.abort(new DOMException(`Creator ${reason} timeout`, 'TimeoutError'));
  };
  const onCancel = () => { dispose(); controller.abort(cancel.reason); };
  cancel.addEventListener('abort', onCancel, { once: true });
  if (cancel.aborted) onCancel();
  else {
    idle = setTimeout(() => expire('initial'), durations.initialMs);
    total = setTimeout(() => expire('total'), durations.totalMs);
  }
  return {
    signal: controller.signal,
    get kind() { return kind; },
    progress() {
      if (disposed) return;
      clearTimeout(idle);
      idle = setTimeout(() => expire('idle'), durations.idleMs);
    },
    dispose,
    // Also bound adapters that do not promptly settle on abort. Late results are
    // observed but ignored; callers must gate side effects with this signal.
    async wait<T>(work: Promise<T>): Promise<T> {
      const signal = controller.signal;
      let stop: (() => void) | undefined;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const aborted = new Promise<never>((_resolve, reject) => {
        // Give cooperative cancellation time to flush partial prose, but never
        // leave the creator slot locked by an adapter that ignores abort.
        stop = () => {
          if (kind) reject(signal.reason);
          else grace = setTimeout(() => reject(signal.reason), cancelGraceMs);
        };
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
      });
      try { return await Promise.race([work, aborted]); }
      finally {
        clearTimeout(grace);
        if (stop) signal.removeEventListener('abort', stop);
      }
    },
  };
}
