import { z } from 'zod';
import { idSchema, nameSchema, roleSchema, timestamps } from './common.js';

export const blockIdentifiers = [
  'main', 'lore_top', 'persona', 'lore_before_char', 'char_description', 'char_personality',
  'char_scenario', 'char_system', 'lore_after_char', 'chat_memory', 'mes_example', 'chat_history',
  'lore_bottom', 'post_history', 'custom',
] as const;

export const promptBlockSchema = z.object({
  id: idSchema,
  identifier: z.enum(blockIdentifiers),
  name: nameSchema,
  role: roleSchema,
  content: z.string(),
  enabled: z.boolean(),
  injection_position: z.enum(['relative', 'at_depth']).optional(),
  injection_depth: z.int().nonnegative().optional(),
});
export const samplerParamsSchema = z.object({
  auto_context_window: z.boolean().optional().prefault(true),
  context_window: z.int().positive().default(32768),
  max_tokens: z.int().positive().default(1024),
  temperature: z.number().min(0).max(2).default(0.85),
  top_p: z.number().min(0).max(1).default(0.95),
  top_k: z.int().nonnegative().optional(),
  min_p: z.number().min(0).max(1).optional(),
  presence_penalty: z.number().min(-2).max(2).optional(),
  frequency_penalty: z.number().min(-2).max(2).optional(),
  stop_sequences: z.array(z.string().min(1)).default([]),
});

export type PromptBlock = z.infer<typeof promptBlockSchema>;
export type SamplerParams = z.infer<typeof samplerParamsSchema>;

const names: Record<Exclude<PromptBlock['identifier'], 'custom'>, string> = {
  main: '主提示词',
  lore_top: '世界书 · 顶部',
  persona: '用户人设',
  lore_before_char: '世界书 · 角色前',
  char_description: '角色描述',
  char_personality: '角色性格',
  char_scenario: '场景设定',
  char_system: '角色系统指令',
  lore_after_char: '世界书 · 角色后',
  chat_memory: '剧情记忆',
  mes_example: '示例对话',
  chat_history: '聊天历史',
  lore_bottom: '世界书 · 底部',
  post_history: '后置指令',
};

export const DEFAULT_PROMPT_BLOCKS: readonly PromptBlock[] = blockIdentifiers
  .filter((identifier) => identifier !== 'custom')
  .map((identifier) => ({
    id: identifier,
    identifier,
    name: names[identifier],
    role: 'system',
    content: identifier === 'main'
      ? 'Reply strictly in-character as {{char}} in a collaborative roleplay with {{user}}, matching the language of the scene and card. Speak naturally with lived-in cadence (allow pauses, brevity, and imperfect human reactions) and show emotion through concrete behavior when it matters (show, don\'t tell) instead of annotating every sentence with filler micro-actions. Avoid the "Rule of Three" parallel sentence cadence, cliché metaphors, and moralizing wrap-up summaries; stop cleanly when {{char}}\'s beat ends without forcing a question hook on every turn.'
      : '',
    enabled: true,
    injection_position: 'relative',
  }));

export const DEFAULT_SAMPLER_PARAMS = samplerParamsSchema.parse({});
export const presetInputSchema = z.object({
  is_protected: z.boolean().default(true),
  name: nameSchema,
  description: z.string().default(''),
  prompt_blocks: z.array(promptBlockSchema).refine(
    (blocks) => new Set(blocks.map(({ id }) => id)).size === blocks.length,
    'Prompt block IDs must be unique',
  ).default(() => DEFAULT_PROMPT_BLOCKS.map((block) => ({ ...block }))),
  sampler_params: samplerParamsSchema.default(() => samplerParamsSchema.parse({})),
  is_default: z.boolean().default(false),
});
export const presetSchema = presetInputSchema.extend({ id: idSchema, ...timestamps });
export type Preset = z.infer<typeof presetSchema>;
