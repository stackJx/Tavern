import { regexScriptInputSchema } from '@tavern/shared';
import type { RegexScriptInput } from '@tavern/shared';

type Scope = Pick<RegexScriptInput, 'scope' | 'character_id'>;
export function normalizeRegex(value: unknown, scope: Scope): RegexScriptInput[] {
  return (Array.isArray(value) ? value : [value]).map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid Regex script');
    const item = raw as Record<string, unknown>;
    const placement = Array.isArray(item.placement) ? item.placement.map(Number) : [2];
    const markdown = item.markdownOnly === true;
    const prompt = item.promptOnly === true;
    return regexScriptInputSchema.parse({
      ...scope, name: item.scriptName ?? item.name ?? 'Regex ' + (index + 1),
      find_regex: item.findRegex, replace_string: item.replaceString ?? '',
      trim_strings: item.trimStrings ?? [],
      apply_to_user: placement.includes(1), apply_to_ai: placement.includes(2),
      apply_to_display: markdown || !prompt, apply_to_prompt: prompt,
      min_depth: item.minDepth ?? null, max_depth: item.maxDepth ?? null,
      enabled: item.disabled !== true, sort_order: 100 + index,
      extensions: item.extensions ?? {},
    });
  });
}

export function exportRegex(scripts: RegexScriptInput[]) {
  return scripts.map((script) => ({
    scriptName: script.name, findRegex: script.find_regex, replaceString: script.replace_string,
    trimStrings: script.trim_strings,
    placement: [...(script.apply_to_user ? [1] : []), ...(script.apply_to_ai ? [2] : [])],
    disabled: !script.enabled, markdownOnly: script.apply_to_display, promptOnly: script.apply_to_prompt,
    minDepth: script.min_depth, maxDepth: script.max_depth, extensions: script.extensions,
  }));
}
