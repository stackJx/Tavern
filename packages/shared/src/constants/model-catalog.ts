import type { ProviderModelInfo } from '../schemas/provider.js';

// These are fallback profiles for model families. A particular deployment may serve a smaller window.
type Profile = Omit<ProviderModelInfo, 'id' | 'name' | 'source'>;
const K = 1024;
const ranges: ReadonlyArray<readonly [RegExp, number, number | undefined, boolean, boolean]> = [
  [/^deepseek-(?:v4|flash)/, 1024 * K, 384 * K, true, false],
  [/^deepseek-(?:r1-distill)/, 32 * K, 8 * K, true, false],
  [/^deepseek-(?:r1|reasoner)/, 64 * K, 8 * K, true, false],
  [/^deepseek-(?:chat|v3)/, 64 * K, 8 * K, false, false],
  [/^gpt-4o-mini/, 128000, 16384, false, true],
  [/^gpt-4o(?:$|[-:])/, 128000, 16384, false, true],
  [/^gpt-4\.1(?:$|[-:])/, 1047576, 32768, false, true],
  [/^gpt-5(?:$|[-:])/, 400000, 128000, true, true],
  [/^o[134](?:$|[-:])/, 200000, 100000, true, true],
  [/^claude-3[-.]5/, 200000, 8192, false, true],
  [/^claude-3[-.]7/, 200000, 64000, true, true],
  [/^claude-(?:opus|sonnet|haiku)-4(?:$|[-.])|^claude-4/, 200000, 64000, true, true],
  [/^gemini-2\.0/, 1024 * K, 8 * K, false, true],
  [/^gemini-(?:2\.5|3)/, 1024 * K, 64 * K, true, true],
  [/^qwen(?:2\.5|3)[-:]?(?:omni|vl)/, 32 * K, 8 * K, false, true],
  [/^qwen3/, 32 * K, 32 * K, true, false],
  [/^qwen2\.5/, 32 * K, 8 * K, false, false],
  [/^qwen/, 32 * K, 8 * K, false, false],
  [/^glm-4(?:\.\d+)?v/, 128 * K, 16 * K, true, true],
  [/^glm-4\.[5-9]/, 128 * K, 16 * K, true, false],
  [/^glm/, 32 * K, 8 * K, false, false],
  [/^kimi-k2\.[56]/, 256 * K, 32 * K, true, true],
  [/^kimi-k2-thinking/, 256 * K, 32 * K, true, false],
  [/^kimi-k2/, 128 * K, 16 * K, false, false],
  [/^kimi(?:$|[-:])/, 32 * K, 8 * K, false, false],
  [/^llama-?3(?:\.[123])?.*(?:vision|11b|90b)/, 128 * K, undefined, false, true],
  [/^llama-?3\.[123]/, 128 * K, undefined, false, false],
  [/^llama-?3/, 8 * K, undefined, false, false],
];

function modelFamilyName(id: string) {
  // Serving aliases often separate the family and version (Qwen_3.8_27B, Qwen-3.8).
  // Normalize for capability detection only; never rewrite the ID sent upstream.
  return (id.trim().toLowerCase().split('/').at(-1) ?? '').replace(/^qwen[-_\s]+(?=\d)/, 'qwen');
}

export function isQwen3Model(id: string): boolean {
  return /^qwen3(?:$|[._:\s-])/.test(modelFamilyName(id));
}

export function catalogModel(id: string): ProviderModelInfo | undefined {
  const name = modelFamilyName(id);
  const match = ranges.find(([family]) => family.test(name));
  if (!match) return;
  const [, context_window, max_output_tokens, supports_reasoning, supports_vision] = match;
  return { id, context_window, max_output_tokens, supports_reasoning, supports_vision, source: 'catalog' };
}

export function enrichModel(model: Omit<ProviderModelInfo, 'source'> & { source?: ProviderModelInfo['source'] }): ProviderModelInfo {
  const profile: Profile | undefined = catalogModel(model.id);
  // Older Qwen serving aliases were cached as ordinary models. Refresh that inferred
  // capability without overriding explicit API capabilities or any deployment limits.
  const refreshQwenReasoning = model.source === 'catalog' && isQwen3Model(model.id);
  return {
    ...model,
    context_window: model.context_window ?? profile?.context_window,
    max_output_tokens: model.max_output_tokens ?? profile?.max_output_tokens,
    supports_reasoning: refreshQwenReasoning ? profile?.supports_reasoning ?? model.supports_reasoning
      : model.supports_reasoning ?? profile?.supports_reasoning,
    supports_vision: model.supports_vision ?? profile?.supports_vision,
    source: model.context_window === undefined && profile?.context_window !== undefined ? 'catalog' : 'api',
  };
}
