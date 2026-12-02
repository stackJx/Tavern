import { z } from 'zod';
import { idSchema } from './common.js';

export const artAspectRatioSchema = z.enum(['1:1', '3:4', '16:9']);
export const artOutputFormatSchema = z.enum(['static', 'gif']);
export const GIF_FRAME_COUNT_OPTIONS = [6, 9, 12, 16] as const;
export const GIF_FRAME_DURATION_OPTIONS = [120, 200, 300] as const;
export function supportsNativeGifModel(model?: string | null) {
  return /\bgpt-image-2\.6(?:[-_.]|$)/i.test((model ?? '').trim());
}
export const artStyleSchema = z.enum([
  'anime',
  'painterly',
  'cinematic',
  'watercolor',
  'ink_wash',
  'noir',
  'gothic',
  'retro_cel',
]);
export const imagePromptDialectSchema = z.enum(['natural', 'booru_tags']);
export const ART_STYLE_OPTIONS = [
  { value: 'anime', label: '二次元立绘' },
  { value: 'painterly', label: '半厚涂幻想' },
  { value: 'cinematic', label: '胶片电影' },
  { value: 'watercolor', label: '水彩淡彩' },
  { value: 'ink_wash', label: '国风水墨' },
  { value: 'noir', label: '暗调霓虹' },
  { value: 'gothic', label: '古典油画' },
  { value: 'retro_cel', label: '复古赛璐璐' },
] as const satisfies readonly { value: z.infer<typeof artStyleSchema>; label: string }[];
export const characterArtTargetSchema = z.enum(['avatar', 'portrait', 'expression']);
export const characterExpressionPresets = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'shy', 'smirk', 'thinking'] as const;
export const worldArtTargetSchema = z.enum(['cover', 'scene', 'entry']);

const artOptions = {
  style: artStyleSchema.default('anime'),
  provider_id: idSchema.optional(),
};
export const IMAGE_PROMPT_REFINE_CHIPS = ['拉近特写', '改为全身或远景', '增强电影感与光影对比', '简化背景减少杂物', '转为雨夜冷色调', '暖阳逆光氛围', '表情更柔和自然'] as const;
export const GIF_MOTION_REFINE_CHIPS = [
  '眨眼与轻呼吸微动',
  '发丝衣袂随风飘动',
  '轻轻抬头回眸再归位',
  '细雨飘落与微光涟漪',
  '烛火或霓虹光影摇曳',
  '花瓣或光点缓缓飘落',
] as const;
const promptOptions = {
  current_prompt: z.string().trim().max(4000).optional(),
  current_negative_prompt: z.string().trim().max(2000).optional(),
  refine_instruction: z.string().trim().max(500).optional(),
  aspect_ratio: artAspectRatioSchema.optional(),
  output_format: artOutputFormatSchema.optional(),
  ...artOptions,
  extra_notes: z.string().max(1000).default(''),
  model_override: z.string().max(200).optional(),
  image_provider_id: idSchema.optional(),
};
const generateOptions = {
  ...artOptions,
  prompt: z.string().trim().max(4000).optional(),
  extra_notes: z.string().max(1000).optional(),
  negative_prompt: z.string().trim().max(2000).optional(),
  output_format: artOutputFormatSchema.optional(),
  frame_count: z.int().min(2).max(16).optional(),
  frame_duration_ms: z.int().min(50).max(2000).optional(),
};
const characterTarget = {
  target: characterArtTargetSchema, expression_name: z.string().trim().min(1).max(40).optional(),
};
const worldTarget = {
  target: worldArtTargetSchema, entry_id: idSchema.optional(), title: z.string().trim().max(120).optional(),
};
export const characterArtPromptRequestSchema = z.object({ ...characterTarget, ...promptOptions });
export const characterArtGenerateRequestSchema = z.object({
  ...characterTarget, ...generateOptions, aspect_ratio: artAspectRatioSchema.default('3:4'), set_as_avatar: z.boolean().default(false),
});
export const worldArtPromptRequestSchema = z.object({ ...worldTarget, ...promptOptions });
export const worldArtGenerateRequestSchema = z.object({
  ...worldTarget, ...generateOptions, aspect_ratio: artAspectRatioSchema.default('16:9'),
});
export const worldArtDeleteRequestSchema = z.object({
  target: worldArtTargetSchema, asset_id: idSchema.optional(), entry_id: idSchema.optional(),
});
export const creatorDraftArtPromptRequestSchema = z.object(promptOptions);
export const creatorDraftArtGenerateRequestSchema = z.object({ ...generateOptions, aspect_ratio: artAspectRatioSchema.optional() });

export const batchDeleteIdsSchema = z.object({ ids: z.array(idSchema).min(1).max(100) });
export const batchDeleteCharactersSchema = batchDeleteIdsSchema.extend({
  force: z.boolean().default(false), delete_embedded_lorebooks: z.boolean().default(false),
});
const count = z.int().nonnegative();
export const characterDeleteImpactSchema = z.object({
  solo_chat_count: count,
  groups: z.array(z.object({ id: idSchema, title: z.string(), participant_count: count, will_delete_group: z.boolean() })),
  other_user_chat_count: count,
  exclusive_embedded_lorebook: z.object({ id: idSchema, name: z.string() }).nullable(),
});
export const lorebookDeleteImpactSchema = z.object({
  bound_character_count: count, embedded_character_name: z.string().nullable(),
  referenced_background_chat_count: count, entry_count: count,
});
export const batchDeleteResultSchema = z.object({
  deleted_ids: z.array(idSchema),
  skipped: z.array(z.object({ id: idSchema, code: z.string(), message: z.string(), details: z.unknown().optional() })),
});

export type ArtAspectRatio = z.infer<typeof artAspectRatioSchema>;
export type ArtOutputFormat = z.infer<typeof artOutputFormatSchema>;
export type ArtStyle = z.infer<typeof artStyleSchema>;
export type ImagePromptDialect = z.infer<typeof imagePromptDialectSchema>;
export type CharacterArtTarget = z.infer<typeof characterArtTargetSchema>;
export type WorldArtTarget = z.infer<typeof worldArtTargetSchema>;
export type CharacterDeleteImpact = z.infer<typeof characterDeleteImpactSchema>;
export type LorebookDeleteImpact = z.infer<typeof lorebookDeleteImpactSchema>;
export type BatchDeleteResult = z.infer<typeof batchDeleteResultSchema>;
export type BatchDeleteCharactersInput = z.input<typeof batchDeleteCharactersSchema>;
export type CharacterArtPromptInput = z.input<typeof characterArtPromptRequestSchema>;
export type CharacterArtGenerateInput = z.input<typeof characterArtGenerateRequestSchema>;
export type WorldArtPromptInput = z.input<typeof worldArtPromptRequestSchema>;
export type WorldArtGenerateInput = z.input<typeof worldArtGenerateRequestSchema>;
export type WorldArtDeleteInput = z.input<typeof worldArtDeleteRequestSchema>;
export type CreatorDraftArtPromptInput = z.input<typeof creatorDraftArtPromptRequestSchema>;
export type CreatorDraftArtGenerateInput = z.input<typeof creatorDraftArtGenerateRequestSchema>;
