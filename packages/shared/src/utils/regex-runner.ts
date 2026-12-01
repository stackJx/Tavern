import type { RegexScriptInput } from '../schemas/regex.js';

export type RegexRule = Pick<RegexScriptInput,
  'find_regex' | 'replace_string' | 'trim_strings' | 'apply_to_user' | 'apply_to_ai' | 'apply_to_display' |
  'apply_to_prompt' | 'min_depth' | 'max_depth' | 'enabled'> & { name?: string; character_id?: string | null };
export interface RegexSample { content: string; role: 'user' | 'assistant' | 'system'; depth: number; characterId?: string }
export interface RegexBatch {
  samples: RegexSample[];
  rules: RegexRule[];
  mode: 'display' | 'prompt';
  validateAll?: boolean;
}

/** Kept self-contained so the same code can execute in a browser or Node worker. */
export function runRegexBatch({ samples, rules, mode, validateAll }: RegexBatch) {
  const limit = 200_000;
  const warnings = new Set<string>();
  const compiled = rules.slice(0, 100).flatMap((rule, index) => {
    const name = rule.name ?? '规则 ' + (index + 1);
    if (!rule.enabled || !(mode === 'display' ? rule.apply_to_display : rule.apply_to_prompt)) return [];
    if (rule.find_regex.length > 4096 || rule.replace_string.length > 16384) {
      warnings.add(name + '：表达式或替换文本过长');
      return [];
    }
    try {
      const literal = /^\/([\s\S]*)\/([a-z]*)$/i.exec(rule.find_regex);
      return [{ rule, name, expression: new RegExp(literal ? literal[1] : rule.find_regex, literal ? literal[2] : 'gm') }];
    } catch {
      if (validateAll || samples.length) warnings.add(name + '：正则表达式无效');
      return [];
    }
  });
  if (rules.length > 100) warnings.add('仅应用排序最前的 100 条规则');
  let matches = 0;
  const contents = samples.map(({ content, role, depth, characterId }) => {
    if (role === 'system' || !compiled.length) return content;
    if (content.length > limit) {
      warnings.add('消息超过 200,000 字符，保留原文');
      return content;
    }
    for (const { rule, name, expression } of compiled) {
      if ((characterId && rule.character_id && rule.character_id !== characterId) || !(role === 'user' ? rule.apply_to_user : rule.apply_to_ai)
        || (rule.min_depth !== null && depth < rule.min_depth) || (rule.max_depth !== null && depth > rule.max_depth)) continue;
      expression.lastIndex = 0;
      let output = '';
      let cursor = 0;
      let count = 0;
      let valid = true;
      let match: RegExpExecArray | null;
      while ((match = expression.exec(content))) {
        if (!match[0].length) { warnings.add(name + '：跳过零长度匹配'); valid = false; break; }
        count++;
        const end = match.index + match[0].length;
        output += content.slice(cursor, match.index);
        let trimmed = match[0];
        for (const item of rule.trim_strings.slice(0, 100)) if (item) trimmed = trimmed.replaceAll(item, '');
        const captured = match;
        const tokens = /\{\{match\}\}|\$\$|\$&|\$\x60|\$'|\$<([^>]+)>|\$(\d{1,2})/g;
        let last = 0;
        for (const token of rule.replace_string.matchAll(tokens)) {
          const index = token.index;
          output += rule.replace_string.slice(last, index);
          const part = token[0];
          if (part === '{{match}}') output += trimmed;
          else if (part === '$$') output += '$';
          else if (part === '$&') output += captured[0];
          else if (part === '$\x60') output += content.slice(0, captured.index);
          else if (part === "$'") output += content.slice(end);
          else if (token[1] !== undefined) output += captured.groups ? captured.groups[token[1]] ?? '' : part;
          else {
            const digits = token[2];
            const slot = Number(digits);
            const first = Number(digits[0]);
            output += slot > 0 && slot < captured.length ? captured[slot] ?? ''
              : digits.length === 2 && first > 0 && first < captured.length ? (captured[first] ?? '') + digits[1] : part;
          }
          last = index + part.length;
          if (output.length > limit) break;
        }
        output += rule.replace_string.slice(last);
        cursor = end;
        if (output.length > limit) { warnings.add(name + '：替换结果过长，保留原文'); valid = false; break; }
        if (!expression.global) break;
      }
      if (valid && count) {
        const result = output + content.slice(cursor);
        if (result.length <= limit) { content = result; matches += count; }
        else warnings.add(name + '：替换结果过长，保留原文');
      }
    }
    return content;
  });
  return { contents, matches, warnings: [...warnings] };
}
export type RegexResult = ReturnType<typeof runRegexBatch>;
