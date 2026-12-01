import { describe, expect, test } from 'vitest';
import { providerSchema } from '@tavern/shared';
import type { ProviderConfig } from '@tavern/shared';
import { z } from 'zod';
import { draftTextLimit, resolveDraftMaxTokens } from '../core/ai-assist/draft-budget.js';
import { generateDraft } from '../core/ai-assist/index.js';
import type { LLMProviderAdapter, StreamChatParams, UnifiedStreamEvent } from '../core/providers/adapter.js';

type BudgetProvider = Pick<ProviderConfig, 'models_meta'>;
const catalogId = 'deepseek-v4.1-flash';
const unknownId = 'fixture-unknown-model';

function metadata(id: string, max_output_tokens?: number): BudgetProvider {
  return { models_meta: [{ id, source: 'api', max_output_tokens }] };
}

describe('resolveDraftMaxTokens', () => {
  test.each([32768, 2048])('uses the API model maximum %i directly, above or below 8192 and ahead of the catalog', (maximum) => {
    expect(resolveDraftMaxTokens(metadata(catalogId, maximum), catalogId)).toBe(maximum);
  });

  test('switches budgets by exact current model ID, never by the default or another model maximum', () => {
    const provider = providerSchema.parse({
      id: 'fixture-provider', name: 'Local fixture', type: 'openai_compatible',
      base_url: 'https://fixture.invalid', models_cache: [], default_model: 'fixture-large',
      models_meta: [
        { id: 'fixture-large', source: 'api', max_output_tokens: 65536 },
        { id: 'fixture-small', source: 'api', max_output_tokens: 2048 },
      ],
      created_at: '', updated_at: '',
    });
    expect(resolveDraftMaxTokens(provider, 'fixture-small')).toBe(2048);
    expect(resolveDraftMaxTokens(provider, 'fixture-large')).toBe(65536);
    expect(resolveDraftMaxTokens(provider, 'fixture')).toBe(8192);
    expect(resolveDraftMaxTokens(provider, 'FIXTURE-LARGE')).toBe(8192);
    expect(resolveDraftMaxTokens(provider, unknownId)).toBe(8192);
    expect(resolveDraftMaxTokens(provider, catalogId)).toBe(393216);
  });

  test.each([
    ['zero', 0],
    ['NaN', Number.NaN],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
    ['negative', -1],
    ['fraction', 1.5],
    ['infinity', Number.POSITIVE_INFINITY],
    ['string', '32768'],
  ])('ignores an invalid API maximum (%s), falling back only for the current model', (_kind, invalid) => {
    // Bypass schema validation solely to exercise the helper's defensive boundary.
    const provider = {
      models_meta: [
        { id: 'unrelated-model', source: 'api', max_output_tokens: 65536 },
        { id: catalogId, source: 'api', max_output_tokens: invalid },
        { id: unknownId, source: 'api', max_output_tokens: invalid },
      ],
    } as unknown as BudgetProvider;
    expect(resolveDraftMaxTokens(provider, catalogId)).toBe(393216);
    expect(resolveDraftMaxTokens(provider, unknownId)).toBe(8192);
  });

  test('uses the catalog output maximum of 393216 when API metadata is absent or has no maximum', () => {
    expect(resolveDraftMaxTokens({ models_meta: [] }, catalogId)).toBe(393216);
    expect(resolveDraftMaxTokens(metadata(catalogId), catalogId)).toBe(393216);
  });

  test('uses 8192 only as the unknown model fallback', () => {
    expect(resolveDraftMaxTokens({ models_meta: [] }, unknownId)).toBe(8192);
    expect(resolveDraftMaxTokens(metadata(unknownId), unknownId)).toBe(8192);
  });

  test('never treats context_window as an output allowance', () => {
    const provider: BudgetProvider = {
      models_meta: [
        { id: catalogId, source: 'api', context_window: 1048576 },
        { id: unknownId, source: 'api', context_window: 1048576 },
        { id: 'fixture-output-model', source: 'api', context_window: 1048576, max_output_tokens: 2048 },
      ],
    };
    expect(resolveDraftMaxTokens(provider, catalogId)).toBe(393216);
    expect(resolveDraftMaxTokens(provider, unknownId)).toBe(8192);
    expect(resolveDraftMaxTokens(provider, 'fixture-output-model')).toBe(2048);
  });
});

describe('draft text memory guard', () => {
  test('retains the baseline guard for small output budgets', () => {
    expect(draftTextLimit(2048)).toBe(180_000);
  });
  test('scales above the old fixed text ceiling for a large model', () => {
    expect(draftTextLimit(393216)).toBe(393216 * 8);
  });
  test('keeps an independent finite memory bound for unreasonable metadata', () => {
    expect(draftTextLimit(Number.MAX_SAFE_INTEGER)).toBe(16 * 1024 * 1024);
  });
});

// Scripted in-memory adapter only: no real provider, fetch, database, or filesystem.
describe('generateDraft model output budgets', () => {
  test.each([32768, 2048])('uses the current metadata maximum %i for both initial generation and repair', async (maximum) => {
    const calls: StreamChatParams[] = [];
    const expected = { name: 'Repaired Keeper' };
    const responses = ['{"name":23}', JSON.stringify(expected)];
    const adapter: LLMProviderAdapter = {
      async *streamChat(params) {
        const text = responses[calls.length];
        calls.push(params);
        if (text === undefined) throw new Error('Unexpected additional draft request');
        yield { type: 'delta', text } satisfies UnifiedStreamEvent;
        yield { type: 'done', finishReason: 'stop' } satisfies UnifiedStreamEvent;
      },
      async testConnection() { throw new Error('No external connection is allowed'); },
      async discoverModels() { throw new Error('No external connection is allowed'); },
    };
    const provider = providerSchema.parse({
      id: 'fixture-provider', name: 'Local fixture', type: 'openai_compatible',
      base_url: 'https://fixture.invalid', models_cache: [], default_model: 'unrelated-model',
      models_meta: [
        { id: 'unrelated-model', source: 'api', max_output_tokens: 65536 },
        { id: catalogId, source: 'api', context_window: 1048576, max_output_tokens: maximum },
      ],
      created_at: '', updated_at: '',
    });
    const result = await generateDraft({
      adapter, provider, model: catalogId, schema: z.object({ name: z.string() }),
      instructions: 'Create a fictional keeper.', input: { name: 'Keeper' },
      signal: new AbortController().signal,
    });
    expect(result).toEqual(expected);
    expect(calls).toHaveLength(2);
    expect(calls.map(({ model }) => model)).toEqual([catalogId, catalogId]);
    expect(calls.map(({ sampler }) => sampler.max_tokens)).toEqual([maximum, maximum]);
    expect(calls[1].sampler.temperature).toBe(0.15);
  });
});
