import { z } from 'zod';
import { artOutputFormatSchema } from './art.js';
import { idSchema, nameSchema, timestamps } from './common.js';

export const imageProviderTypeSchema = z.enum(['openai_compatible', 'gemini', 'comfyui']);
export const imageProviderModelDiscoverySchema = z.object({
  type: imageProviderTypeSchema,
  base_url: z.string().trim().min(1),
  api_key: z.string().trim().optional(),
  provider_id: idSchema.optional(),
});
export const imageModelOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  isImage: z.boolean().optional(),
});
export type ImageModelOption = z.infer<typeof imageModelOptionSchema>;
export type ImageProviderModelDiscovery = z.infer<typeof imageProviderModelDiscoverySchema>;
export const imageProviderInputSchema = z.object({
  name: nameSchema,
  type: imageProviderTypeSchema,
  base_url: z.string().trim().min(1),
  api_key: z.string().trim().default(''),
  default_model: z.string().trim().default(''),
  default_style: z.string().trim().default('anime'),
  extra_headers: z.record(z.string(), z.string()).default({}),
  is_default: z.boolean().default(false),
});
export const imageProviderSchema = imageProviderInputSchema.extend({ id: idSchema, ...timestamps });
export const publicImageProviderSchema = imageProviderSchema.omit({ api_key: true, extra_headers: true }).extend({
  has_api_key: z.boolean(),
  api_key_masked: z.string().nullable(),
});
export const generateIllustrationRequestSchema = z.object({
  swipeIndex: z.int().nonnegative().optional(),
  prompt: z.string().trim().min(1).max(8000).optional(),
  negativePrompt: z.string().trim().max(2000).optional(),
  userNotes: z.string().trim().max(1000).optional(),
  baseNegativePrompt: z.string().trim().max(2000).optional(),
  basePrompt: z.string().trim().max(8000).optional(),
  refineInstruction: z.string().trim().max(500).optional(),
  style: z.string().trim().min(1).max(100).optional(),
  providerId: idSchema.optional(),
  aspectRatio: z.enum(['16:9', '3:4', '1:1']).optional(),
  outputFormat: artOutputFormatSchema.optional(),
  frameCount: z.int().min(2).max(16).optional(),
  frameDurationMs: z.int().min(50).max(2000).optional(),
});
export const messageIllustrationSchema = z.object({
  id: idSchema, message_id: idSchema, swipe_index: z.int().nonnegative(), chat_id: idSchema,
  asset_path: z.string(), prompt_used: z.string(), style: z.string(), provider_name: z.string(), model: z.string(),
  created_at: z.string(),
});
export type ImageProvider = z.infer<typeof imageProviderSchema>;
export type PublicImageProvider = z.infer<typeof publicImageProviderSchema>;
export type GenerateIllustrationRequest = z.infer<typeof generateIllustrationRequestSchema>;
export type MessageIllustration = z.infer<typeof messageIllustrationSchema>;
