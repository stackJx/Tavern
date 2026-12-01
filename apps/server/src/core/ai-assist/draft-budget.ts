import { catalogModel } from '@tavern/shared';
import type { ProviderConfig } from '@tavern/shared';

const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** Output limits are not context windows. Prefer this deployment's discovered model limit. */
export function resolveDraftMaxTokens(provider: Pick<ProviderConfig, 'models_meta'>, model: string): number {
  const discovered = provider.models_meta?.find(({ id }) => id === model)?.max_output_tokens;
  if (positiveInteger(discovered)) return discovered;
  const reference = catalogModel(model)?.max_output_tokens;
  if (positiveInteger(reference)) return reference;
  // Some compatible APIs return IDs only. An unknown maximum cannot safely be invented.
  return 8192;
}

/** Independent memory guard, scaled so a large model budget is not cut off at the old 180k-character limit. */
export function draftTextLimit(maxTokens: number): number {
  return Math.max(180_000, Math.min(maxTokens * 8, 16 * 1024 * 1024));
}
