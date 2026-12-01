import { useEffect, useRef, useState } from 'react';
import type { Message, RegexScript } from '@tavern/shared';
import type { RegexBatch, RegexResult } from '@tavern/shared/regex-runner';

export function useRegexDisplay(messages: Message[], rules?: RegexScript[], groupFocus?: string) {
  const input = useRef(messages);
  const [rendered, setRendered] = useState<Map<string, string>>();
  useEffect(() => { input.current = messages; }, [messages]);

  useEffect(() => {
    if (!rules?.length) return;
    let worker: Worker | undefined;
    let current: Message[] | undefined;
    let processed: Message[] | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    function finish(contents: string[]) {
      clearTimeout(watchdog);
      if (!current) return;
      const batch = current;
      setRendered(new Map(batch.map(({ id }, index) => [id, contents[index]])));
      processed = batch;
      current = undefined;
    }
    function fallback() {
      worker?.terminate();
      worker = undefined;
      if (current) finish(current.map(({ content }) => content));
    }
    setRendered(undefined);
    function tick() {
      if (processed === input.current || current) return;
      current = input.current;
      try {
        if (!worker) {
          worker = new Worker(new URL('./display.worker.ts', import.meta.url), { type: 'module' });
          worker.onmessage = ({ data }: MessageEvent<RegexResult>) => finish(data.contents);
          worker.onerror = fallback;
        }
        const work: RegexBatch = {
          rules: rules!, mode: 'display',
          samples: current.map(({ role, content, speaker_character_id }, index, path) => ({
            role, content, depth: path.length - 1 - index, characterId: groupFocus ? speaker_character_id ?? groupFocus : undefined,
          })),
        };
        worker.postMessage(work);
        watchdog = setTimeout(fallback, 600);
      } catch { fallback(); }
    }
    tick();
    const timer = setInterval(tick, 60);
    return () => { clearInterval(timer); clearTimeout(watchdog); worker?.terminate(); };
  }, [rules, groupFocus]);

  return rules?.length ? rendered ?? new Map<string, string>() : undefined;
}
