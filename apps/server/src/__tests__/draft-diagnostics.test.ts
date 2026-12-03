import { describe, expect, test } from 'vitest';
import { providerSchema } from '@tavern/shared';
import { z } from 'zod';
import { generateDraft, InvalidDraft, parseDraft } from '../core/ai-assist/index.js';
import type { LLMProviderAdapter, StreamChatParams, UnifiedStreamEvent } from '../core/providers/adapter.js';

const secret = 'sk-private-model-secret-123456789';
const provider = providerSchema.parse({
  id: 'fixture', name: 'Fixture', type: 'openai_compatible', api_key: secret,
  base_url: 'https://fixture.invalid', models_cache: [], default_model: 'fixture-model',
  models_meta: [{ id: 'fixture-model', source: 'api', max_output_tokens: 2048 }],
  created_at: '', updated_at: '',
});
const schema = z.object({ name: z.string(), entries: z.array(z.object({ title: z.string() })).optional() });

function run(responses: { text: string; finishReason?: string }[], customSchema: z.ZodType = schema) {
  const calls: StreamChatParams[] = [];
  let closed = 0;
  const adapter: LLMProviderAdapter = {
    async *streamChat(params) {
      const response = responses[calls.length];
      calls.push({ ...params, messages: [...params.messages] });
      if (!response) throw new Error('Unexpected extra attempt');
      try {
        yield { type: 'delta', text: response.text } satisfies UnifiedStreamEvent;
        yield { type: 'done', finishReason: response.finishReason } satisfies UnifiedStreamEvent;
      } finally { closed++; }
    },
    async testConnection() { throw new Error('No network'); },
    async discoverModels() { throw new Error('No network'); },
  };
  const result = generateDraft({
    adapter, provider, model: 'fixture-model', schema: customSchema,
    instructions: 'Create a draft.', input: {}, signal: new AbortController().signal,
  });
  return { result, calls, closed: () => closed };
}

async function failure(result: Promise<unknown>) {
  try { await result; }
  catch (error) {
    expect(error).toBeInstanceOf(InvalidDraft);
    return error as InvalidDraft;
  }
  throw new Error('Expected invalid draft');
}

describe('draft diagnostics', () => {
  test.each([
    ['', 'empty'],
    ['  ```json\n\n``` ', 'empty'],
    ['not JSON ' + secret, 'json'],
    ['{"name":"' + secret, 'truncated'],
    ['{"name":4}', 'schema'],
  ] as const)('categorizes invalid drafts without returning their text (%s)', async (text, reason) => {
    const { result, calls } = run([{ text }, { text }]);
    const error = await failure(result);
    expect(error.reason).toBe(reason);
    expect(error.message.length).toBeGreaterThan(15);
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(error.message).not.toContain(secret);
    expect(calls).toHaveLength(2);
    expect(calls[1].messages.at(-1)?.content).toContain(error.message);
    expect(calls[1].messages.at(-1)?.content).not.toContain(secret);
    expect(calls.map(({ sampler }) => sampler.max_tokens)).toEqual([2048, 2048]);
  });

  test('reports only safe field paths and codes, never custom issue messages or values', async () => {
    const text = JSON.stringify({ name: secret, entries: [{ title: 42 }] });
    const custom = schema.superRefine((_value, context) => {
      context.addIssue({ code: 'custom', path: [secret], message: secret });
    });
    const { result } = run([{ text }, { text }], custom);
    const error = await failure(result);
    expect(error.issues).toContainEqual({ path: '$.entries[item].title', code: 'invalid_type' });
    expect(JSON.stringify(error)).not.toContain(secret);
  });

  test('masks dynamic record keys and custom refinement paths', async () => {
    // Not the configured API key: these must be removed by path sanitization,
    // not merely by the streaming credential filter.
    const secret = 'private-dynamic-model-key-and-value';
    const custom = z.object({ records: z.record(z.string(), z.number()) }).superRefine((_value, context) => {
      context.addIssue({ code: 'custom', path: [secret], message: secret });
    });
    const text = JSON.stringify({ records: { [secret]: 'bad' } });
    const { result } = run([{ text }, { text }], custom);
    const error = await failure(result);
    expect(error.issues).toContainEqual({ path: '$.records[key]', code: 'invalid_type' });
    expect(JSON.stringify(error)).not.toContain(secret);
    const refined = z.object({ name: z.string() }).superRefine((_value, context) => {
      context.addIssue({ code: 'custom', path: [secret], message: secret });
    });
    const second = run([{ text: '{"name":"ok"}' }, { text: '{"name":"ok"}' }], refined);
    expect((await failure(second.result)).issues).toEqual([{ path: '$[key]', code: 'custom' }]);
  });

  test('does not expose strict-object unknown keys or enum values', async () => {
    const secret = 'private-unknown-key-and-invalid-enum-value';
    const custom = z.object({ kind: z.enum(['fact', 'promise']) }).strict();
    const text = JSON.stringify({ kind: secret, [secret]: secret });
    const { result, calls } = run([{ text }, { text }], custom);
    const error = await failure(result);
    expect(error.issues).toEqual([
      { path: '$.kind', code: 'invalid_value' }, { path: '$', code: 'unrecognized_keys' },
    ]);
    expect(error.message + JSON.stringify(error) + calls[1].messages.at(-1)?.content).not.toContain(secret);
  });

  test.each(['length', 'max_tokens', 'MAX_TOKENS'])('retains a safe length finish category (%s)', async (finishReason) => {
    const { result, calls } = run([{ text: 'invalid', finishReason }, { text: 'invalid', finishReason }]);
    const error = await failure(result);
    expect(error.reason).toBe('truncated');
    expect(error.finishReason).toBe('length');
    expect(calls[1].messages.at(-1)?.content).toContain('close every JSON');
  });

  test('maps arbitrary finish reasons to a safe category', async () => {
    const { result } = run([{ text: '', finishReason: secret }, { text: '', finishReason: secret }]);
    const error = await failure(result);
    expect(error.finishReason).toBe('other');
    expect(error.message + JSON.stringify(error)).not.toContain(secret);
  });

  test('retries output memory guards once, closes streams and keeps token maximum', async () => {
    const { result, calls, closed } = run([{ text: 'x'.repeat(180_001) }, { text: 'x'.repeat(180_001) }]);
    const error = await failure(result);
    expect(error.reason).toBe('output_limit');
    expect(calls).toHaveLength(2);
    expect(closed()).toBe(2);
    expect(calls[1].messages.at(-1)?.content).toContain('concise');
    expect(calls.map(({ sampler }) => sampler.max_tokens)).toEqual([2048, 2048]);
  });

  test('preserves valid fenced JSON, repair and credential filtering', async () => {
    expect(parseDraft(schema, '```json\n{"name":"Keeper"}\n```')).toEqual({ name: 'Keeper' });
    expect(parseDraft(schema, '{"name":3}')).toBeUndefined();
    expect(parseDraft(schema, 'not json')).toBeUndefined();
    const { result, calls } = run([{ text: '{"name":3}' }, { text: JSON.stringify({ name: secret }), finishReason: 'length' }]);
    await expect(result).resolves.toEqual({ name: '[redacted]' });
    expect(calls).toHaveLength(2);
    expect(calls[1].sampler.temperature).toBe(0.15);
    const valid = run([{ text: '{"name":"Keeper"}', finishReason: 'stop' }]);
    await expect(valid.result).resolves.toEqual({ name: 'Keeper' });
    expect(valid.calls).toHaveLength(1);
  });

  test('does not expose throwing schema refinement errors', async () => {
    const custom = z.string().transform(() => { throw new Error(secret); });
    expect(parseDraft(custom, '"value"')).toBeUndefined();
    const { result } = run([{ text: '"value"' }, { text: '"value"' }], custom);
    const error = await failure(result);
    expect(error.reason).toBe('schema');
    expect(error.message + JSON.stringify(error)).not.toContain(secret);
  });
});
