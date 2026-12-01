import { enrichModel, providerModelInfoSchema } from '@tavern/shared';
import type { ProviderModelInfo } from '@tavern/shared';
import { asRecord, UpstreamError } from './adapter.js';

export function positiveLimit(...values: unknown[]) {
  return values.find((value): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
}

export function capabilities(value: unknown, supported: readonly string[]) {
  return Array.isArray(value) ? value.some((entry) => typeof entry === 'string' && supported.includes(entry.toLowerCase())) : undefined;
}

function boolean(...values: unknown[]) {
  return values.find((value): value is boolean => typeof value === 'boolean');
}

export function openAIFields(entry: Record<string, unknown>) {
  const limits = asRecord(entry.limits);
  const top = asRecord(entry.top_provider);
  const architecture = asRecord(entry.architecture);
  const effort = asRecord(entry.effort);
  return {
    context_window: positiveLimit(entry.context_length, entry.context_window, entry.max_context_length, entry.max_model_len, entry.max_input_tokens,
      top.context_length, limits.context_window, limits.max_input_tokens),
    max_output_tokens: positiveLimit(entry.max_completion_tokens, entry.max_output_tokens, top.max_completion_tokens,
      top.max_output_tokens, limits.max_output_tokens, limits.max_completion_tokens),
    supports_reasoning: boolean(entry.supports_reasoning, entry.reasoning, entry.thinking)
      ?? (capabilities(entry.supported_parameters, ['reasoning', 'include_reasoning', 'reasoning_effort']) || capabilities(effort.supported_levels, ['high', 'max']) || undefined),
    supports_vision: boolean(entry.supports_vision) ?? capabilities(architecture.input_modalities ?? entry.input_modalities, ['image', 'vision', 'video']),
  };
}

export type RawModel = Omit<ProviderModelInfo, 'source'>;

export function modelEntries(value: unknown, parse: (entry: Record<string, unknown>) => (RawModel | undefined)): RawModel[] {
  if (!Array.isArray(value)) throw new UpstreamError();
  const models = new Map<string, RawModel>();
  for (const item of value) {
    const model = parse(asRecord(item));
    if (!model) continue;
    const parsed = providerModelInfoSchema.safeParse({ ...model, source: 'api' });
    if (parsed.success && !models.has(parsed.data.id)) models.set(parsed.data.id, model);
  }
  return [...models.values()].slice(0, 5000);
}

export function discoverCompatible(data: unknown, nameKey = 'name') {
  return modelEntries(data, (entry) => typeof entry.id === 'string' && entry.id.trim()
    ? { id: entry.id.trim(), name: typeof entry[nameKey] === 'string' && entry[nameKey].trim() ? entry[nameKey].trim() : undefined, ...openAIFields(entry) }
    : undefined);
}

export const withCatalog = (models: RawModel[]) => models.map(enrichModel);
