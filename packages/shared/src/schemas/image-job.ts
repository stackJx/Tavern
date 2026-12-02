import { z } from 'zod';
import { idSchema } from './common.js';
import { generateIllustrationRequestSchema } from './illustration.js';
import { characterArtGenerateRequestSchema, worldArtGenerateRequestSchema, creatorDraftArtGenerateRequestSchema, imagePromptDialectSchema } from './art.js';

export const imageJobKindSchema = z.enum([
  'chat_illustration',
  'character_art',
  'world_art',
  'creator_art',
]);

export const imageJobStatusSchema = z.enum([
  'queued',
  'prompting',
  'rendering',
  'succeeded',
  'failed',
  'cancelled',
]);

export const createImageJobRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('chat_illustration'),
    chat_id: idSchema,
    message_id: idSchema,
    auto_prompt: z.boolean().default(true),
    args: generateIllustrationRequestSchema,
  }),
  z.object({
    kind: z.literal('character_art'),
    character_id: idSchema,
    args: characterArtGenerateRequestSchema,
  }),
  z.object({
    kind: z.literal('world_art'),
    lorebook_id: idSchema,
    args: worldArtGenerateRequestSchema,
  }),
  z.object({
    kind: z.literal('creator_art'),
    session_id: idSchema,
    args: creatorDraftArtGenerateRequestSchema,
  }),
]);

export const imageJobResultSchema = z.object({
  asset_path: z.string(),
  prompt: z.string(),
  negative_prompt: z.string().optional(),
  dialect: imagePromptDialectSchema.optional(),
  fallback: z.boolean().optional(),
  extracted_anchor: z.string().optional(),
  illustration_id: idSchema.optional(),
  swipe_index: z.int().nonnegative().optional(),
  target: z.string().optional(),
  uri: z.string().optional(),
  entry_id: idSchema.optional(),
});

export const imageJobSchema = z.object({
  id: idSchema,
  kind: imageJobKindSchema,
  status: imageJobStatusSchema,
  dedupe_key: z.string(),
  target_id: idSchema,
  target_label: z.string(),
  request: z.record(z.string(), z.unknown()).default({}),
  result: imageJobResultSchema.nullable().default(null),
  error_code: z.string().nullable().default(null),
  error_message: z.string().nullable().default(null),
  started_at: z.string().nullable().default(null),
  finished_at: z.string().nullable().default(null),
  created_at: z.string(),
  updated_at: z.string(),
});

export type ImageJob = z.infer<typeof imageJobSchema>;
export type ImageJobKind = z.infer<typeof imageJobKindSchema>;
export type ImageJobResult = z.infer<typeof imageJobResultSchema>;
export type ImageJobStatus = z.infer<typeof imageJobStatusSchema>;
export type CreateImageJobRequest = z.infer<typeof createImageJobRequestSchema>;
