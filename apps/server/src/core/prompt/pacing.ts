import type { PacingConfig, ProviderModelInfo, RegenerateHint, ReplyLength } from '@tavern/shared';

const PACING_RULES: Record<Exclude<PacingConfig['pacing_mode'], 'off'>, string> = {
  beat: 'Strict turn-based pacing: advance the scene by only ONE immediate beat (one reaction, line of dialogue, or micro-action). Focus on the present moment; do NOT fast-forward time, resolve conflicts prematurely, or summarize future events. End on an open conversational or physical hook for {{user}}.',
  balanced: 'Measured pacing: develop the current interaction naturally without skipping across scenes or wrapping up major arcs in a single turn.',
  story: 'Fluid narrative pacing: advance the scene smoothly while leaving key decisions and reactions to {{user}}.',
};

const LENGTH_RULES: Record<Exclude<ReplyLength, 'auto'>, string> = {
  short: 'Length constraint: concise and punchy—1 to 2 brief paragraphs (~80–180 Chinese characters / 50–120 English words). Skip decorative filler.',
  medium: 'Length constraint: balanced—2 to 3 focused paragraphs (~180–360 Chinese characters / 120–240 English words).',
  long: 'Length constraint: immersive literary prose—3 to 5 paragraphs (~400–750 Chinese characters / 260–480 English words) rich in atmosphere and subtext.',
};

const LENGTH_TOKEN_CAPS: Record<ReplyLength, number> = {
  short: 450,
  medium: 850,
  long: 1600,
  auto: Infinity,
};

const ANTI_GODMODDING_RULE =
  'Never speak, act, decide, or narrate inner thoughts for {{user}}. Control only {{char}} (and minor background details if needed). Stop immediately at the point where {{user}}\'s reaction is required.';

const ANTI_SLOP_RULE =
  'Avoid listing three parallel physical reactions in a row (Rule of Three) and avoid philosophical/moralizing wrap-up sentences; convey emotion through concrete actions and spoken lines instead of abstract exposition.';

const GROUP_NUDGE_LINE =
  '[Group Nudge: Next speaker is {{char}}. Reply ONLY as {{char}}; never write dialogue, reactions, or narration for other group characters or {{user}}.]';

function resolveEffectiveReplyLength(replyLength: ReplyLength, hint?: RegenerateHint): ReplyLength {
  if (hint === 'shorter') {
    return replyLength === 'long' ? 'medium' : 'short';
  }
  if (hint === 'more_detail') {
    return 'long';
  }
  return replyLength;
}

function normalizeStopName(raw?: string | null): string | undefined {
  const name = raw?.trim();
  if (!name || name.length < 2 || /[\r\n]/.test(name)) return undefined;
  return name;
}

/** Build the Depth-0 pacing and anti-godmodding directive, or undefined when completely off. */
export function buildPacingDirective(
  config: PacingConfig,
  options?: { isGroup?: boolean; regenerateHint?: RegenerateHint },
): string | undefined {
  const hint = options?.regenerateHint;
  if (config.pacing_mode === 'off' && config.reply_length === 'auto' && !config.anti_godmodding && !hint) {
    return undefined;
  }

  const parts: string[] = [];

  if (config.pacing_mode !== 'off') {
    parts.push(PACING_RULES[config.pacing_mode]);
  }
  if (hint === 'slower') {
    parts.push('Override: slow the pacing significantly for this turn—stay within the current second and focus purely on a single micro-interaction.');
  }
  if (config.anti_godmodding) {
    parts.push(ANTI_GODMODDING_RULE);
  }

  const effectiveLength = resolveEffectiveReplyLength(config.reply_length, hint);
  if (effectiveLength !== 'auto') {
    parts.push(LENGTH_RULES[effectiveLength]);
  }
  if (hint === 'more_detail' && config.reply_length === 'long') {
    parts.push('Override: expand with richer sensory detail, atmosphere, and character subtext while staying grounded in the scene.');
  } else if (hint === 'shorter' && config.reply_length === 'short') {
    parts.push('Override: make this reply noticeably tighter and shorter than the previous attempt.');
  }

  parts.push(ANTI_SLOP_RULE);

  if (options?.isGroup) {
    parts.push(GROUP_NUDGE_LINE);
  }

  return parts.join('\n');
}

/** Merge user stop sequences with newline-prefixed anti-godmodding stops, capped at maxStops. */
export function buildStopSequences(input: {
  baseStops?: readonly string[];
  pacing: PacingConfig;
  userName?: string | null;
  otherGroupNames?: readonly (string | null | undefined)[];
  maxStops?: number;
}): string[] {
  const limit = Math.max(0, input.maxStops ?? 4);
  if (limit === 0) return [];

  const result: string[] = [];
  const seen = new Set<string>();
  const push = (stop: string) => {
    if (stop && !seen.has(stop) && result.length < limit) {
      seen.add(stop);
      result.push(stop);
    }
  };

  for (const base of input.baseStops ?? []) {
    push(base);
  }

  if (input.pacing.anti_godmodding && input.pacing.auto_stop_sequences && result.length < limit) {
    const user = normalizeStopName(input.userName);
    if (user) {
      push(`\n${user}:`);
      push(`\n${user}：`);
    }
    for (const rawOther of input.otherGroupNames ?? []) {
      if (result.length >= limit) break;
      const other = normalizeStopName(rawOther);
      if (other) push(`\n${other}:`);
    }
  }

  return result;
}

/** Resolve effective max_tokens while leaving reasoning models untouched and buffering state blocks. */
export function resolveEffectiveMaxTokens(input: {
  baseMaxTokens: number;
  pacing: PacingConfig;
  modelInfo?: Pick<ProviderModelInfo, 'supports_reasoning'> | null;
  stateEnabled?: boolean;
  regenerateHint?: RegenerateHint;
}): number {
  if (input.modelInfo?.supports_reasoning === true) {
    return input.baseMaxTokens;
  }

  let cap: number;
  if (input.pacing.soft_max_tokens !== null) {
    cap = input.regenerateHint === 'shorter'
      ? Math.min(input.pacing.soft_max_tokens, 480)
      : input.pacing.soft_max_tokens;
  } else {
    const effectiveLength = resolveEffectiveReplyLength(input.pacing.reply_length, input.regenerateHint);
    cap = LENGTH_TOKEN_CAPS[effectiveLength];
  }

  if (input.stateEnabled && cap !== Infinity) {
    cap += 280;
  }

  return Math.max(120, Math.min(input.baseMaxTokens, cap));
}
