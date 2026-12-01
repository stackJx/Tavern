import { runRegexBatch } from '@tavern/shared/regex-runner';
import type { RegexBatch } from '@tavern/shared/regex-runner';

self.onmessage = (event: MessageEvent<RegexBatch>) => self.postMessage(runRegexBatch(event.data));
