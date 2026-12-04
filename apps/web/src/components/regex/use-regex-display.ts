import { useEffect, useRef, useState } from 'react';
import type { Message, RegexScript } from '@tavern/shared';
import type { RegexBatch, RegexResult } from '@tavern/shared/regex-runner';

const THROTTLE_MS = 60;
const WATCHDOG_MS = 600;

interface Inflight { messages: Message[]; indices: number[]; full: boolean }

/**
 * Applies display regex rules in a worker that only exists while rules do. Samples are independent
 * (a result depends only on its own content/role/depth/characterId), so when only message contents
 * changed (same length, same rules) just the changed indices are re-run.
 */
export function useRegexDisplay(messages: Message[], rules?: RegexScript[], groupFocus?: string) {
  const [rendered, setRendered] = useState<Map<string, string>>();
  const latest = useRef(messages);
  const ctx = useRef<{ rules?: RegexScript[]; groupFocus?: string }>({});
  const worker = useRef<Worker>(undefined);
  const prev = useRef<Message[]>(undefined);
  const map = useRef(new Map<string, string>());
  const inflight = useRef<Inflight>(undefined);
  const lastRun = useRef(0);
  const throttle = useRef<ReturnType<typeof setTimeout>>(undefined);
  const watchdog = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pump = useRef<() => void>(() => {});
  latest.current = messages;

  function stop() {
    clearTimeout(throttle.current);
    clearTimeout(watchdog.current);
    throttle.current = undefined;
    worker.current?.terminate();
    worker.current = undefined;
    inflight.current = undefined;
  }

  function finish(contents: string[]) {
    clearTimeout(watchdog.current);
    const job = inflight.current;
    if (!job) return;
    inflight.current = undefined;
    const next = job.full ? new Map<string, string>() : new Map(map.current);
    const old = prev.current;
    job.indices.forEach((i, k) => {
      if (!job.full && old?.[i] && old[i].id !== job.messages[i].id) next.delete(old[i].id);
      next.set(job.messages[i].id, contents[k] ?? job.messages[i].content);
    });
    map.current = next;
    prev.current = job.messages;
    lastRun.current = Date.now();
    setRendered(next);
    pump.current();
  }

  function fallback() {
    const job = inflight.current;
    clearTimeout(watchdog.current);
    worker.current?.terminate();
    worker.current = undefined;
    if (job) finish(job.indices.map((i) => job.messages[i].content));
  }

  pump.current = function process() {
    const rs = ctx.current.rules;
    if (!rs?.length || inflight.current || throttle.current) return;
    const msgs = latest.current;
    const before = prev.current;
    if (msgs === before) return;
    const wait = THROTTLE_MS - (Date.now() - lastRun.current);
    if (wait > 0) {
      throttle.current = setTimeout(() => { throttle.current = undefined; pump.current(); }, wait);
      return;
    }
    const full = !before || before.length !== msgs.length;
    const indices: number[] = [];
    for (let i = 0; i < msgs.length; i++) if (full || before[i] !== msgs[i]) indices.push(i);
    if (!indices.length) { prev.current = msgs; return; }
    inflight.current = { messages: msgs, indices, full };
    lastRun.current = Date.now();
    const focus = ctx.current.groupFocus;
    try {
      if (!worker.current) {
        const w = new Worker(new URL('./display.worker.ts', import.meta.url), { type: 'module' });
        w.onmessage = ({ data }: MessageEvent<RegexResult>) => finish(data.contents);
        w.onerror = fallback;
        worker.current = w;
      }
      const work: RegexBatch = {
        rules: rs, mode: 'display',
        samples: indices.map((i) => {
          const { role, content, speaker_character_id } = msgs[i];
          return { role, content, depth: msgs.length - 1 - i, characterId: focus ? speaker_character_id ?? focus : undefined };
        }),
      };
      worker.current.postMessage(work);
      watchdog.current = setTimeout(fallback, WATCHDOG_MS);
    } catch { fallback(); }
  };

  const hasRules = !!rules?.length;

  // Full reset when rules or group focus change (or rules become empty); worker dies with the effect.
  useEffect(() => {
    ctx.current = { rules, groupFocus };
    prev.current = undefined;
    map.current = new Map();
    setRendered(undefined);
    pump.current();
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rules, groupFocus, hasRules]);

  useEffect(() => { pump.current(); }, [messages]);

  return hasRules ? rendered ?? new Map<string, string>() : undefined;
}
