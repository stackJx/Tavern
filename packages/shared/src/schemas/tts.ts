import { z } from 'zod';
import { idSchema, nameSchema, timestamps } from './common.js';

export const ttsProviderTypeSchema = z.enum(['openai_compatible', 'siliconflow', 'fish_audio', 'browser']);
export const ttsProviderInputSchema = z.object({
  name: nameSchema,
  type: ttsProviderTypeSchema,
  base_url: z.string().trim().default(''),
  api_key: z.string().trim().default(''),
  default_model: z.string().trim().default(''),
  default_voice: z.string().trim().default(''),
  extra_headers: z.record(z.string(), z.string()).default({}),
  is_default: z.boolean().default(false),
});
export const ttsProviderSchema = ttsProviderInputSchema.extend({ id: idSchema, ...timestamps });
export const publicTtsProviderSchema = ttsProviderSchema.omit({ api_key: true, extra_headers: true }).extend({
  has_api_key: z.boolean(),
  api_key_masked: z.string(),
});
export const characterVoiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  tts_provider_id: idSchema.nullable().default(null),
  voice_id: z.string().default(''),
  model: z.string().default(''),
  speed: z.number().min(0.5).max(2).default(1),
  speak_mode: z.enum(['all', 'dialogue_only']).default('all'),
});
export const ttsSynthesizeRequestSchema = z.object({
  messageId: idSchema.optional(), chatId: idSchema.optional(), characterId: idSchema.optional(),
  text: z.string().min(1).max(8000), providerId: idSchema.optional(), voice: z.string().optional(),
  speed: z.number().min(0.5).max(2).optional(),
  speak_mode: characterVoiceConfigSchema.shape.speak_mode.optional(),
});
export type TtsProvider = z.infer<typeof ttsProviderSchema>;
export type PublicTtsProvider = z.infer<typeof publicTtsProviderSchema>;
export type CharacterVoiceConfig = z.infer<typeof characterVoiceConfigSchema>;
export type TtsSynthesizeRequest = z.infer<typeof ttsSynthesizeRequestSchema>;
