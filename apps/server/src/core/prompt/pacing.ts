import type {
  Character,
  DialogueDensity,
  PacingConfig,
  PromptMessage,
  ProviderConfig,
  ProviderModelInfo,
  RegenerateHint,
  ReplyLength,
} from '@tavern/shared';

const PACING_RULES_EN: Record<Exclude<PacingConfig['pacing_mode'], 'off'>, string> = {
  beat: 'Single-beat pacing: advance the scene by only ONE immediate beat (a direct line, reaction, or brief action). Stay in the present moment without fast-forwarding or wrapping up arcs; stop cleanly when the beat lands instead of forcing a trailing question hook.',
  balanced: 'Measured pacing: develop the current interaction naturally without skipping across scenes or wrapping up major arcs in a single turn.',
  story: 'Fluid narrative pacing: advance the scene smoothly while leaving key decisions and reactions to {{user}}.',
};

const PACING_RULES_ZH: Record<Exclude<PacingConfig['pacing_mode'], 'off'>, string> = {
  beat: '单拍节奏：只推进眼下这一句对话或一个即时反应，不跳时间、不总结后续。说完或做完当下动作即可自然停下，不必每轮强行抛反问或引导钩子。',
  balanced: '自然推进：顺着当前互动接话，不跨场景跳步，也不一口气收束整段矛盾。',
  story: '剧情展开：顺滑推演当前场景，把关键选择和反应留给 {{user}}。',
};

const LENGTH_RULES_EN: Record<Exclude<ReplyLength, 'auto'>, string> = {
  short: 'Length constraint: concise and punchy—1 to 2 brief paragraphs (~80–180 Chinese characters / 50–120 English words). Skip decorative filler.',
  medium: 'Length constraint: balanced—2 to 3 focused paragraphs (~180–360 Chinese characters / 120–240 English words).',
  long: 'Length constraint: immersive literary prose—3 to 5 paragraphs (~400–750 Chinese characters / 260–480 English words) rich in atmosphere and subtext.',
};

const LENGTH_RULES_ZH: Record<Exclude<ReplyLength, 'auto'>, string> = {
  short: '篇幅控制：干脆精炼，1–2 短段（约 60–180 字），不注水。',
  medium: '篇幅控制：适中自然，2–3 段（约 150–340 字），有话就说、说完就停。',
  long: '篇幅控制：细腻展开，3–5 段（约 380–750 字），重质感与潜台词。',
};

const DENSITY_RULES_EN: Record<Exclude<DialogueDensity, 'balanced'>, string> = {
  dialogue_first: 'Dialogue-first delivery: let spoken dialogue carry 80%+ of the reply with 0–1 brief physical cue only when it truly matters.',
  descriptive: 'Descriptive delivery: weave tactile sensory cues, surroundings, and body language alongside dialogue without abstract summarizing.',
};

const DENSITY_RULES_ZH: Record<Exclude<DialogueDensity, 'balanced'>, string> = {
  dialogue_first: '对白优先：口语对话占 80% 以上，仅在必要时带 0–1 笔简短动作，不为每句话配动作字幕。',
  descriptive: '画面描写：在自然对话之外保留环境质感、光影与肢体细节，但用具体动作物件代替抽象心理总结。',
};

const LENGTH_TOKEN_CAPS: Record<ReplyLength, number> = {
  short: 450,
  medium: 850,
  long: 1600,
  auto: Infinity,
};

const ANTI_GODMODDING_RULE_EN =
  'Never speak, act, decide, or narrate inner thoughts for {{user}}. Control only {{char}} (and minor background details if needed). Stop immediately at the point where {{user}}\'s reaction is required.';

const ANTI_GODMODDING_RULE_ZH =
  '绝不代写 {{user}} 的台词、动作、决定或心理；只写 {{char}} 自己的反应，在合适的地方停下。';

const ANTI_SLOP_RULE_EN =
  'Avoid listing three parallel physical reactions in a row (Rule of Three) and avoid philosophical/moralizing wrap-up sentences; speak in lived-in voice instead of stock AI exposition.';

const ANTI_SLOP_RULE_ZH =
  '说地道口语人话，允许停顿、省略与情绪瑕疵；不用“不是……而是……”“与其说……不如说……”等翻译腔或升华总结结尾，禁用三连排比（Rule of Three）。';

const GROUP_NUDGE_LINE_EN =
  '[Group Nudge: Next speaker is {{char}}. Reply ONLY as {{char}}; never write dialogue, reactions, or narration for other group characters or {{user}}.]';

const GROUP_NUDGE_LINE_ZH =
  '[群聊提示：本轮轮到 {{char}} 发言。只以 {{char}} 本人接话，绝不代写其他角色或 {{user}} 的台词与动作。]';

/** Detect whether character definitions and recent history are primarily Chinese or English. */
export function detectPromptLanguage(input: {
  character: Pick<Character, 'name' | 'description' | 'personality' | 'first_mes'>;
  history?: readonly PromptMessage[];
}): 'zh' | 'en' {
  const sample = [
    input.character.name,
    input.character.description,
    input.character.personality,
    input.character.first_mes,
    ...(input.history ?? []).slice(-3).map((message) => message.content),
  ].join('\n');
  const han = sample.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = sample.match(/[A-Za-z]/g)?.length ?? 0;
  return han >= 12 || (han + latin > 0 && han / (han + latin) >= 0.2) ? 'zh' : 'en';
}

/** Resolve a safe dialogue-opening assistant prefill only for compatible non-reasoning providers. */
export function resolveDialoguePrefill(input: {
  enabled: boolean;
  provider: Pick<ProviderConfig, 'type' | 'base_url'>;
  model: string;
  modelInfo?: Pick<ProviderModelInfo, 'supports_reasoning'> | null;
  continuation?: boolean;
  language: 'zh' | 'en';
}): string | undefined {
  if (!input.enabled || input.continuation || input.modelInfo?.supports_reasoning === true) {
    return undefined;
  }
  if (input.provider.type === 'gemini') {
    return undefined;
  }
  if (input.provider.type === 'openai_compatible') {
    if (/api\.openai\.com/i.test(input.provider.base_url) || /^(?:gpt-[56]|o[134])(?:$|[-.])/i.test(input.model.trim())) {
      return undefined;
    }
  }
  return input.language === 'zh' ? '“' : '"';
}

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

/** Build the Depth-0 pacing, density, and anti-godmodding directive, or undefined when completely off. */
export function buildPacingDirective(
  config: PacingConfig,
  options?: { isGroup?: boolean; regenerateHint?: RegenerateHint; language?: 'zh' | 'en' },
): string | undefined {
  const hint = options?.regenerateHint;
  const language = options?.language ?? 'en';
  const density = config.dialogue_density ?? 'balanced';
  if (config.pacing_mode === 'off' && config.reply_length === 'auto' && !config.anti_godmodding && !hint && density === 'balanced') {
    return undefined;
  }

  const zh = language === 'zh';
  const parts: string[] = [];

  if (config.pacing_mode !== 'off') {
    parts.push((zh ? PACING_RULES_ZH : PACING_RULES_EN)[config.pacing_mode]);
  }
  if (hint === 'slower') {
    parts.push(zh
      ? '本轮重写：明显放慢节奏，停留在当前几秒的微交互里。'
      : 'Override: slow the pacing significantly for this turn—stay within the current second and focus purely on a single micro-interaction.');
  }
  if (hint === 'natural') {
    parts.push(zh
      ? '本轮重写（去 AI 味）：保持剧情事实与人设不变，去掉翻译腔、套路微动作（如推眼镜、勾嘴角、低半个调）、“不是……而是……”句式和升华结尾，改成真正像本人日常开口说的人话。'
      : 'Override (anti-slop): preserve plot facts and character voice, but scrub translationese, stock micro-action clichés, antithesis filler, and wrap-up commentary into natural lived-in speech.');
  }
  if (config.anti_godmodding) {
    parts.push(zh ? ANTI_GODMODDING_RULE_ZH : ANTI_GODMODDING_RULE_EN);
  }

  const effectiveLength = resolveEffectiveReplyLength(config.reply_length, hint);
  if (effectiveLength !== 'auto') {
    parts.push((zh ? LENGTH_RULES_ZH : LENGTH_RULES_EN)[effectiveLength]);
  }
  if (density !== 'balanced') {
    parts.push((zh ? DENSITY_RULES_ZH : DENSITY_RULES_EN)[density]);
  }
  if (hint === 'more_detail' && config.reply_length === 'long') {
    parts.push(zh
      ? '本轮重写：补充更具体的感官环境细节与潜台词，但不要写成空洞总结。'
      : 'Override: expand with richer sensory detail, atmosphere, and character subtext while staying grounded in the scene.');
  } else if (hint === 'shorter' && config.reply_length === 'short') {
    parts.push(zh
      ? '本轮重写：比上一版更短更干脆。'
      : 'Override: make this reply noticeably tighter and shorter than the previous attempt.');
  }

  parts.push(zh ? ANTI_SLOP_RULE_ZH : ANTI_SLOP_RULE_EN);

  if (options?.isGroup) {
    parts.push(zh ? GROUP_NUDGE_LINE_ZH : GROUP_NUDGE_LINE_EN);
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
