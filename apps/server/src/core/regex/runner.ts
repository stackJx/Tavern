import { Worker } from 'node:worker_threads';
import { runRegexBatch } from '@tavern/shared';
import type { RegexBatch, RegexResult } from '@tavern/shared';

let active = 0;
export async function runRegex(work: RegexBatch): Promise<RegexResult> {
  const original = work.samples.map(({ content }) => content);
  const fallback = (warning?: string) => ({ contents: original, matches: 0, warnings: warning ? [warning] : [] });
  if (!work.rules.length) return fallback();
  if (active >= 4) return fallback('正则工作线程繁忙，保留原文');
  active++;
  let worker: Worker | undefined;
  try {
    worker = new Worker(
      'const { parentPort, workerData } = require("node:worker_threads");'
      + 'const __name = (value) => value;'
      + 'parentPort.postMessage((' + runRegexBatch.toString() + ')(workerData));',
      { eval: true, workerData: work, resourceLimits: { maxOldGenerationSizeMb: 96 } },
    );
    const current = worker;
    return await new Promise<RegexResult>((resolve) => {
      const timer = setTimeout(() => finish(fallback('正则执行超时，保留原文')), 600);
      function finish(result: RegexResult) { clearTimeout(timer); resolve(result); }
      current.once('message', finish);
      current.once('error', () => finish(fallback('正则执行失败，保留原文')));
      current.once('exit', () => finish(fallback('正则工作线程已退出，保留原文')));
    });
  } catch {
    return fallback('正则工作线程不可用，保留原文');
  } finally {
    if (worker) await worker.terminate().catch(() => {});
    active--;
  }
}
