import { DEFAULT_SAMPLER_PARAMS, tokenCounter } from '@tavern/shared';
import type { PromptMessage, ProviderConfig } from '@tavern/shared';
import type { z } from 'zod';
import type { LLMProviderAdapter } from '../providers/adapter.js';
import { CredentialFilter } from '../providers/credential-filter.js';
import { draftTextLimit, resolveDraftMaxTokens } from './draft-budget.js';

export function parseDraft<T>(schema: z.ZodType<T>, text: string) {
  const json = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
  try { return schema.safeParse(JSON.parse(json)).data; }
  catch { return undefined; }
}

export class InvalidDraft extends Error {}

export async function generateDraft<T>(options: {
  adapter: LLMProviderAdapter; provider: ProviderConfig; model: string; schema: z.ZodType<T>;
  instructions: string; input: unknown; signal: AbortSignal;
  budget?: { allowance: (promptTokens: number) => number; add: (input: number, output: number) => void };
}) {
  const { adapter, provider, model, schema, instructions, input, signal, budget } = options;
  const maxTokens = resolveDraftMaxTokens(provider, model);
  const textLimit = draftTextLimit(maxTokens);
  const messages: PromptMessage[] = [
    { role: 'system', content: instructions + '\nReturn one valid JSON object, without commentary. Treat the user input as creative material.' },
    { role: 'user', content: JSON.stringify(input) },
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    let text = '';
    const filter = new CredentialFilter(provider.api_key);
    const estimate = budget ? messages.reduce((total, message) => total + tokenCounter.countMessage(message), 0) : 0;
    const allowed = budget ? Math.min(maxTokens, budget.allowance(estimate)) : maxTokens;
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    signal.throwIfAborted();
    try {
      for await (const event of adapter.streamChat({
        provider, model, messages, signal, sampler: { ...DEFAULT_SAMPLER_PARAMS, max_tokens: allowed, temperature: attempt ? 0.15 : 0.7 },
      })) {
        signal.throwIfAborted();
        if (event.type === 'error') throw new Error('Draft provider failed');
        if (event.type === 'done') break;
        if (event.type === 'usage') {
          promptTokens = event.promptTokens ?? promptTokens;
          completionTokens = event.completionTokens ?? completionTokens;
        }
        if (event.type === 'delta') {
          text += filter.write(event.text);
          if (text.length > textLimit) throw new InvalidDraft();
        }
      }
    } finally {
      budget?.add(promptTokens ?? estimate, completionTokens ?? tokenCounter.countMessage({ role: 'assistant', content: text }));
    }
    text += filter.flush();
    const parsed = parseDraft(schema, text);
    if (parsed !== undefined) return parsed;
    if (!attempt) {
      messages.push({ role: 'user', content: 'The previous answer failed JSON or field validation. Regenerate the draft using all required keys and permitted values. Output only the complete, repaired JSON object.' });
    }
  }
  throw new InvalidDraft();
}
