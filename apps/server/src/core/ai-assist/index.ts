import { DEFAULT_SAMPLER_PARAMS, tokenCounter } from '@tavern/shared';
import type { PromptMessage, ProviderConfig } from '@tavern/shared';
import { z } from 'zod';
import type { LLMProviderAdapter } from '../providers/adapter.js';
import { CredentialFilter } from '../providers/credential-filter.js';
import { draftTextLimit, resolveDraftMaxTokens } from './draft-budget.js';

export type DraftFailureReason = 'empty' | 'json' | 'schema' | 'output_limit' | 'truncated';
export type DraftFinishReason = 'stop' | 'length' | 'content_filter' | 'tool_calls' | 'other';
export type DraftIssue = { path: string; code: string };

const descriptions: Record<DraftFailureReason, string> = {
  empty: 'The model returned an empty draft',
  json: 'The draft was not valid JSON',
  schema: 'The draft failed field validation',
  output_limit: 'The draft exceeded the safe output size limit',
  truncated: 'The model returned an incomplete draft',
};

export class InvalidDraft extends Error {
  constructor(
    readonly reason: DraftFailureReason = 'schema',
    readonly issues: readonly DraftIssue[] = [],
    readonly finishReason?: DraftFinishReason,
  ) {
    super(descriptions[reason] + (issues.length ? ` (${issues.map(({ path, code }) => `${path}: ${code}`).join('; ')})` : '')
      + (finishReason ? ` [finish: ${finishReason}]` : ''));
    this.name = 'InvalidDraft';
  }
}

function safeFinishReason(reason: string | undefined): DraftFinishReason | undefined {
  if (reason === undefined) return undefined;
  if (reason === 'max_tokens' || reason === 'MAX_TOKENS') return 'length';
  if (reason === 'end_turn') return 'stop';
  return reason === 'stop' || reason === 'length' || reason === 'content_filter' || reason === 'tool_calls' ? reason : 'other';
}

// Only schema-owned object keys may enter diagnostics. Record keys, refinement
// paths and array indices originate in model data and must never be echoed.
function safeIssuePath(schema: z.ZodType, path: PropertyKey[]): string {
  let current: z.ZodType | undefined = schema;
  let result = '$';
  for (const part of path.slice(0, 8)) {
    while (current instanceof z.ZodOptional || current instanceof z.ZodNullable || current instanceof z.ZodDefault
      || current instanceof z.ZodReadonly || current instanceof z.ZodCatch) current = current.unwrap() as z.ZodType;
    if (current instanceof z.ZodObject && typeof part === 'string' && Object.hasOwn(current.shape, part)
      && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(part)) {
      result += `.${part}`;
      current = current.shape[part];
    } else if (current instanceof z.ZodArray && typeof part === 'number') {
      result += '[item]';
      current = current.element as z.ZodType;
    } else {
      result += '[key]';
      break;
    }
  }
  return result;
}

function incompleteJson(text: string) {
  let quoted = false;
  let escaped = false;
  const stack: string[] = [];
  for (const char of text) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') stack.push(char);
    else if (char === '}' || char === ']') {
      if (stack.pop() !== (char === '}' ? '{' : '[')) return false;
    }
  }
  return quoted || stack.length > 0;
}

function inspectDraft<T>(schema: z.ZodType<T>, text: string, finishReason?: DraftFinishReason):
  { data: T; error?: never } | { data?: never; error: InvalidDraft } {
  const json = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
  if (!json) return { error: new InvalidDraft(finishReason === 'length' ? 'truncated' : 'empty', [], finishReason) };
  let value: unknown;
  try { value = JSON.parse(json); }
  catch {
    return { error: new InvalidDraft(finishReason === 'length' || incompleteJson(json) ? 'truncated' : 'json', [], finishReason) };
  }
  try {
    const parsed = schema.safeParse(value);
    if (parsed.success) return { data: parsed.data };
    const issues = parsed.error.issues.slice(0, 6).map((issue) => ({
      path: safeIssuePath(schema, issue.path),
      code: issue.code,
    }));
    return { error: new InvalidDraft('schema', issues, finishReason) };
  } catch {
    // User-supplied refinements/transforms may throw with sensitive values.
    return { error: new InvalidDraft('schema', [], finishReason) };
  }
}

/** Compatibility API: malformed or schema-invalid drafts still return undefined. */
export function parseDraft<T>(schema: z.ZodType<T>, text: string) {
  return inspectDraft(schema, text).data;
}

function repairFeedback(error: InvalidDraft) {
  const guidance: Record<DraftFailureReason, string> = {
    empty: 'Return a non-empty JSON object.',
    json: 'Correct JSON syntax; do not include prose or markdown fences.',
    schema: 'Use all required keys and permitted field types and values.',
    output_limit: 'Keep field content concise enough to fit the output limit.',
    truncated: 'Keep field content concise and close every JSON string, array and object.',
  };
  return `${error.message}. ${guidance[error.reason]} Regenerate the complete draft as one valid JSON object, without commentary.`;
}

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
    let finishReason: DraftFinishReason | undefined;
    let outputLimit = false;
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
        if (event.type === 'done') {
          finishReason = safeFinishReason(event.finishReason);
          break;
        }
        if (event.type === 'usage') {
          promptTokens = event.promptTokens ?? promptTokens;
          completionTokens = event.completionTokens ?? completionTokens;
        }
        if (event.type === 'delta') {
          text += filter.write(event.text);
          if (text.length > textLimit) { outputLimit = true; break; }
        }
      }
    } finally {
      budget?.add(promptTokens ?? estimate, completionTokens ?? tokenCounter.countMessage({ role: 'assistant', content: text }));
    }
    text += filter.flush();
    const result = outputLimit || text.length > textLimit
      ? { error: new InvalidDraft('output_limit', [], finishReason) }
      : inspectDraft(schema, text, finishReason);
    if (!result.error) return result.data;
    if (attempt) throw result.error;
    messages.push({ role: 'user', content: repairFeedback(result.error) });
  }
  throw new InvalidDraft();
}
