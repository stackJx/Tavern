import { SCENE_CUE_PRESET_IDS, findSceneCuePreset } from '../constants/scene-cues.js';
import { z } from 'zod';
import { chatVaultConfigSchema } from './vault.js';
import type { VaultRecall } from './vault.js';
import type { MessageIllustration } from './illustration.js';
import { extensionsSchema, idSchema, nameSchema, roleSchema, timestamps } from './common.js';
import type { Role } from './common.js';
import { characterSchema } from './character.js';
import type { Character } from './character.js';
import type { Persona } from './persona.js';
import type { PublicProvider } from './provider.js';
import type { Lorebook, LoreTrace } from './lorebook.js';
import type { RegexScript } from './regex.js';
import type { Preset, PromptBlock } from './preset.js';

import type { MessageState } from './state.js';

export const memoryConfigSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(['auto', 'manual']).default('auto'),
  compact_threshold_ratio: z.number().min(0.4).max(0.92).default(0.72),
  min_messages_to_compact: z.int().min(4).max(100).default(8),
  keep_recent_messages: z.int().min(2).max(30).default(6),
  skip_compacted_history: z.boolean().default(true),
  provider_id: idSchema.nullable().default(null),
  model_override: z.string().trim().nullable().default(null),
  max_summary_tokens: z.int().min(200).max(2500).default(800),
  custom_prompt: z.string().default(''),
});
export type MemoryConfig = z.infer<typeof memoryConfigSchema>;

export const chatMemorySchema = z.object({
  id: idSchema,
  chat_id: idSchema,
  covered_until_message_id: idSchema.nullable(),
  covered_message_count: z.int().nonnegative(),
  summary: z.string(),
  source: z.enum(['auto', 'manual']),
  model: z.string(),
  token_count: z.int().nonnegative(),
  saved_tokens: z.int().nonnegative(),
  is_stale: z.boolean().default(false),
  ...timestamps,
});
export type ChatMemory = z.infer<typeof chatMemorySchema>;

export const branchInfoSchema = z.object({
  index: z.int().nonnegative(),
  count: z.int().positive(),
  siblingIds: z.array(idSchema),
});
export type BranchInfo = z.infer<typeof branchInfoSchema>;

export const chatTreeNodeSchema = z.object({
  id: idSchema,
  parent_id: idSchema.nullable(),
  seq: z.int().positive(),
  role: roleSchema,
  excerpt: z.string(),
  swipe_count: z.int().positive(),
  active_swipe_index: z.int().nonnegative(),
  is_on_active_path: z.boolean(),
  created_at: z.string(),
});
export type ChatTreeNode = z.infer<typeof chatTreeNodeSchema>;
export interface ChatTree {
  active_leaf_message_id: string | null;
  has_branches: boolean;
  nodes: ChatTreeNode[];
}

export const swipeSwitchSchema = z.object({ index: z.int().nonnegative() }).strict();
export const branchSwitchSchema = z.object({ targetMessageId: idSchema }).strict();
export const branchCloneSchema = z.object({ untilMessageId: idSchema, title: nameSchema.optional() }).strict();
export const memoryUpdateSchema = z.object({ summary: z.string() }).strict();
export const memoryCompactRequestSchema = z.object({
  force: z.boolean().default(false),
  fromScratch: z.boolean().default(false),
}).strict();

export const visualConfigSchema = z.object({
  vn_mode: z.boolean().default(false),
  ambience_path: z.string().nullable().default(null),
  ambience_volume: z.number().min(0).max(1).default(0.35),
  background_path: z.string().nullable().default(null), // e.g. 'backgrounds/xxx.webp' 或 '<charId>/assets/bg.png'
  background_blur: z.int().min(0).max(24).default(6),
  background_dim: z.number().min(0.1).max(0.95).default(0.68),
  portrait_mode: z.enum(['off', 'side', 'overlay']).default('off'),
  portrait_frame: z.enum(['auto', 'none', 'soft', 'card']).default('auto'),
  portrait_asset_path: z.string().nullable().default(null),
  auto_expression: z.boolean().default(false),
});
export type VisualConfig = z.infer<typeof visualConfigSchema>;

export const chatModeSchema = z.enum(['single', 'group']);
export const replyLengthSchema = z.enum(['short', 'medium', 'long', 'auto']);
export const pacingModeSchema = z.enum(['beat', 'balanced', 'story', 'off']);
export const dialogueDensitySchema = z.enum(['dialogue_first', 'balanced', 'descriptive']);
export const regenerateHintSchema = z.enum(['shorter', 'slower', 'more_detail', 'natural']);

export const pacingConfigSchema = z.object({
  pacing_mode: pacingModeSchema.default('beat'),
  reply_length: replyLengthSchema.default('medium'),
  anti_godmodding: z.boolean().default(true),
  auto_stop_sequences: z.boolean().default(true),
  trim_incomplete: z.boolean().default(true),
  soft_max_tokens: z.int().min(120).max(4096).nullable().default(null),
  vn_paragraph_paging: z.boolean().default(true),
  dialogue_density: dialogueDensitySchema.default('balanced'),
  anti_repetition: z.boolean().default(true),
  avoid_phrases: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  dialogue_prefill: z.boolean().default(false),
});
export type ReplyLength = z.infer<typeof replyLengthSchema>;
export type PacingMode = z.infer<typeof pacingModeSchema>;
export type DialogueDensity = z.infer<typeof dialogueDensitySchema>;
export type RegenerateHint = z.infer<typeof regenerateHintSchema>;
export type PacingConfig = z.infer<typeof pacingConfigSchema>;

export const groupConfigSchema = z.object({
  activation_strategy: z.enum(['round_robin', 'random', 'manual']).default('round_robin'),
  allow_self_reply: z.boolean().default(false),
  auto_continue_count: z.int().min(1).max(3).default(1),
});
export const participantSettingsSchema = z.object({
  sort_order: z.int().default(0), talkativeness: z.number().min(0).max(1).default(0.6), muted: z.boolean().default(false),
});
export const chatParticipantSchema = participantSettingsSchema.extend({
  chat_id: idSchema, character_id: idSchema, character: characterSchema.optional(),
});
export type ChatParticipant = z.infer<typeof chatParticipantSchema>;
export type GroupConfig = z.infer<typeof groupConfigSchema>;

export const chatInputSchema = z.object({
  owner_user_id: idSchema.nullable().default(null),
  title: nameSchema,
  vault_config: chatVaultConfigSchema.default(() => chatVaultConfigSchema.parse({})),
  chat_mode: chatModeSchema.default('single'),
  group_config: groupConfigSchema.default(() => groupConfigSchema.parse({})),
  memory_config: memoryConfigSchema.default(() => memoryConfigSchema.parse({})),
  pacing_config: pacingConfigSchema.default(() => pacingConfigSchema.parse({})),
  state_enabled: z.boolean().nullable().default(null),
  visual_config: visualConfigSchema.default(() => visualConfigSchema.parse({})),
  character_id: idSchema,
  persona_id: idSchema.nullable().default(null),
  preset_id: idSchema.nullable().default(null),
  provider_id: idSchema.nullable().default(null),
  model_override: z.string().trim().nullable().default(null),
  author_note: z.string().default(''),
  author_note_depth: z.int().nonnegative().default(2),
  author_note_role: roleSchema.default('system'),
  active_lorebook_ids: z.array(idSchema).default([]),
});
export const chatSchema = chatInputSchema.extend({ id: idSchema, active_leaf_message_id: idSchema.nullable().default(null), ...timestamps });
export const chatCreateSchema = chatInputSchema.extend({
  title: nameSchema.optional(),
  character_id: idSchema.optional(),
  participant_ids: z.array(idSchema).max(6).default([]),
  greetingIndex: z.int().nonnegative().default(0),
});
export const messageSchema = z.object({
  id: idSchema,
  chat_id: idSchema,
  parent_id: idSchema.nullable(),
  seq: z.int().positive(),
  role: roleSchema,
  speaker_character_id: idSchema.nullable().default(null),
  content: z.string(),
  swipes: z.array(z.string()),
  active_swipe_index: z.int().nonnegative(),
  token_count: z.int().nonnegative(),
  metadata: extensionsSchema,
  branch: branchInfoSchema.optional(),
  ...timestamps,
});
export const sceneCueTypeSchema = z.enum(['time_skip', 'scene_change', 'character_prompt', 'event']);
export const sceneCuePresetIdSchema = z.enum(SCENE_CUE_PRESET_IDS);
export const sceneCueInputSchema = z.strictObject({
  type: sceneCueTypeSchema, presetId: sceneCuePresetIdSchema.optional(),
  text: z.string().trim().max(300).optional(), location: z.string().trim().max(120).optional(),
  atmosphere: z.string().trim().max(120).optional(), recordInHistory: z.boolean().optional(),
}).superRefine((input, ctx) => {
  if (!(input.presetId || input.text || input.location || input.atmosphere))
    ctx.addIssue({ code: 'custom', message: 'Choose a preset or enter a scene cue' });
  if (input.presetId && findSceneCuePreset(input.presetId)?.type !== input.type)
    ctx.addIssue({ code: 'custom', path: ['presetId'], message: 'Preset must match cue type' });
});
export const sceneCueMetaSchema = z.object({
  type: sceneCueTypeSchema, presetId: sceneCuePresetIdSchema.optional(), label: z.string().trim().min(1).max(32),
  summary: z.string().trim().min(1).max(240), targetSpeakerName: z.string().trim().max(120).optional(),
});
export type SceneCueInput = z.infer<typeof sceneCueInputSchema>;
export type SceneCueMeta = z.infer<typeof sceneCueMetaSchema>;
export const parseSceneCueMeta = (metadata: Record<string, unknown>) => sceneCueMetaSchema.safeParse(metadata.sceneCue).data;
export const streamRequestSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('send'), content: z.string().refine((content) => content.trim().length > 0),
    sceneCue: sceneCueInputSchema.optional(), parentMessageId: idSchema.nullable().optional(), speakerCharacterId: idSchema.optional(), directorNote: z.string().trim().max(500).optional() }),
  z.object({ mode: z.literal('scene_cue'), sceneCue: sceneCueInputSchema, parentMessageId: idSchema.nullable().optional(), speakerCharacterId: idSchema.optional() }),
  z.object({ mode: z.literal('group_next'), speakerCharacterId: idSchema.optional() }),
  z.object({ mode: z.literal('regenerate'), targetMessageId: idSchema.optional(), strategy: z.enum(['auto', 'swipe', 'branch']).default('auto'), hint: regenerateHintSchema.optional() }),
  z.object({ mode: z.literal('continue') }),
]);
export const replySuggestionsResponseSchema = z.object({
  suggestions: z.array(z.string().trim().min(1).max(200)).max(3),
});

export const draftPolishStyleSchema = z.enum([
  'natural',
  'concise',
  'detailed',
  'dialogue',
]);

export const DRAFT_POLISH_STYLE_OPTIONS = [
  { value: 'natural', label: '自然沉浸' },
  { value: 'concise', label: '精炼干练' },
  { value: 'detailed', label: '细腻文学' },
  { value: 'dialogue', label: '偏重台词' },
] as const satisfies readonly { value: z.infer<typeof draftPolishStyleSchema>; label: string }[];

export const polishDraftRequestSchema = z.object({
  draft: z.string().trim().min(1).max(2000),
  style: draftPolishStyleSchema.default('natural'),
});

export const polishDraftResponseSchema = z.object({
  polished: z.string().trim().min(1).max(4000),
});

export type DraftPolishStyle = z.infer<typeof draftPolishStyleSchema>;
export type PolishDraftRequest = z.infer<typeof polishDraftRequestSchema>;
export type PolishDraftResponse = z.infer<typeof polishDraftResponseSchema>;

export type ReplySuggestionsResponse = z.infer<typeof replySuggestionsResponseSchema>;
export const usageSchema = z.object({
  promptTokens: z.number().optional(),
  completionTokens: z.number().optional(),
  totalTokens: z.number().optional(),
});
export const swipeMetaSchema = z.object({
  reasoning: z.string().optional(), model: z.string().optional(),
  status: z.enum(['completed', 'aborted', 'error']).optional(), usage: usageSchema.optional(),
  finishReason: z.string().optional(), createdAt: z.string().optional(),
  trimmed: z.boolean().optional(),
});
export type SwipeMetaItem = z.infer<typeof swipeMetaSchema>;
export interface MemoryHint {
  needsCompact: boolean;
  reason: 'watermark' | 'dropped' | 'none';
  occupancyRatio: number;
  uncompactedCount: number;
}
export interface ChatMemoryDetail {
  memory: ChatMemory | null;
  coveredIndex: number;
  uncompactedCount: number;
  compacting: boolean;
  occupancyRatio: number;
  history: ChatMemory[];
}
export type Chat = z.infer<typeof chatSchema>;
export type Message = z.infer<typeof messageSchema>;
export type StreamRequest = z.infer<typeof streamRequestSchema>;
export type Usage = z.infer<typeof usageSchema>;
export interface ChatSseEvents {
  start: { cueMessage?: Message; userMessageId?: string; assistantMessageId: string; strategy?: 'swipe' | 'branch'; state?: MessageState | null; speakerCharacterId?: string };
  reasoning: { text: string };
  delta: { text: string };
  done: { message: Message; usage?: Usage; memoryHint?: MemoryHint; state?: MessageState; hasMore?: boolean };
  error: { code: string; message: string };
}

export const promptPreviewRequestSchema = z.object({ draftUserMessage: z.string().optional() });
export type PromptMessage = { role: Role; content: string };
export type PromptSource = PromptBlock['identifier'] | 'history' | 'lore_at_depth' | 'author_note' | 'state_context' | 'group_cast' | 'memory_vault' | 'pacing_control' | 'prompt_shield' | 'director_note';
export type InspectedMessage = PromptMessage & { source: PromptSource; tokens: number };
export interface PromptPreview {
  messages: InspectedMessage[];
  stats: {
    totalTokens: number;
    contextWindow: number;
    contextSource: 'model' | 'preset';
    maxResponseTokens: number;
    fixedTokens: number;
    historyTokens: number;
    memoryTokens: number;
    vaultTokens: number;
    compactedMessagesCount: number;
    loreTokens: number;
    droppedMessagesCount: number;
  };
  loreTrace: LoreTrace;
  vaultRecall?: VaultRecall[];
}

export const messageEditSchema = z.union([
  z.object({ content: z.string() }).strict(),
  z.object({ greetingIndex: z.int().nonnegative() }).strict(),
]);
export interface ChatDetail extends Chat {
  illustrations: MessageIllustration[];
  state: MessageState | null;
  character: Character;
  participants?: ChatParticipant[];
  speakers?: Record<string, Character>;
  persona: Persona | null;
  preset: Preset | null;
  provider: PublicProvider | null;
  model: string | null;
  messages: Message[];
  memory: ChatMemory | null;
  has_branches: boolean;
  regex_scripts?: RegexScript[];
  lorebooks: Lorebook[];
}
