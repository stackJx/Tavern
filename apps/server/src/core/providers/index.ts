import type { ProviderType } from '@tavern/shared';
import { anthropicAdapter } from './anthropic.js';
import type { Fetch, LLMProviderAdapter } from './adapter.js';
import { geminiAdapter } from './gemini.js';
import { openaiAdapter } from './openai.js';

export function createAdapters(fetcher: Fetch = (...args) => fetch(...args)): Record<ProviderType, LLMProviderAdapter> {
  return {
    openai_compatible: openaiAdapter(fetcher),
    anthropic: anthropicAdapter(fetcher),
    gemini: geminiAdapter(fetcher),
  };
}
