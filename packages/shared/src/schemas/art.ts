import { z } from 'zod';
import { idSchema } from './common.js';

export const artAspectRatioSchema = z.enum(['1:1', '3:4', '16:9']);
export const artStyleSchema = z.enum(['anime', 'cinematic', 'watercolor', 'noir']);
export const characterArtTargetSchema = z.enum(['avatar', 'portrait', 'expression']);
export const characterExpressionPresets = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'shy', 'smirk', 'thinking'] as const;
export const worldArtTargetSchema = z.enum(['cover', 'scene', 'entry']);

const artOptions = {
  style: artStyleSchema.default('anime'),
  provider_id: idSchema.optional(),
};
const promptOptions = {
  ...artOptions, extra_notes: z.string().max(1000).default(''), model_override: z.string().max(200).optional(),
};
const generateOptions = { ...artOptions, prompt: z.string().trim().max(4000).optional() };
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
export type ArtStyle = z.infer<typeof artStyleSchema>;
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
