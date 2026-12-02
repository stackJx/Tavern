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
export const ttsEmotionModeSchema = z.enum(['auto', 'llm', 'off']);
export type TtsEmotionMode = z.infer<typeof ttsEmotionModeSchema>;

export const QWEN_AUDIO_31_MODEL = 'qwen-audio-3.1-tts-plus';
export const QWEN_AUDIO_31_VOICES = [
  { id: 'longanhuan_v3.1', label: '龙安欢', hint: '活泼自然 · 默认推荐' },
  { id: 'longanlingxin_v3.1', label: '龙安灵心', hint: '柔和细腻 · 叙事倾诉' },
  { id: 'longanfengyue_v3.1', label: '龙安风月', hint: '清雅沉稳 · 御姐冷感' },
  { id: 'xunanchuan_v3.1', label: '寻安川', hint: '磁性男声 · 沉稳低语' },
] as const;

export function supportsTtsInstructions(model: string) {
  return /qwen-audio-3\.[01]-tts-(?:plus|flash)|gpt-4o-mini-tts/i.test(model.trim());
}

export const characterVoiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  tts_provider_id: idSchema.nullable().default(null),
  voice_id: z.string().default(''),
  model: z.string().default(''),
  speed: z.number().min(0.5).max(2).default(1),
  speak_mode: z.enum(['all', 'dialogue_only']).default('dialogue_only'),
  emotion_mode: ttsEmotionModeSchema.default('auto'),
  voice_style: z.string().trim().max(120).default(''),
});
export const ttsSynthesizeRequestSchema = z.object({
  messageId: idSchema.optional(), chatId: idSchema.optional(), characterId: idSchema.optional(),
  text: z.string().min(1).max(8000), providerId: idSchema.optional(), voice: z.string().optional(),
  speed: z.number().min(0.5).max(2).optional(),
  speak_mode: characterVoiceConfigSchema.shape.speak_mode.optional(),
  instructions: z.string().trim().max(240).optional(),
  emotion_mode: ttsEmotionModeSchema.optional(),
});
export type TtsProvider = z.infer<typeof ttsProviderSchema>;
export type PublicTtsProvider = z.infer<typeof publicTtsProviderSchema>;
export type CharacterVoiceConfig = z.infer<typeof characterVoiceConfigSchema>;
export type TtsSynthesizeRequest = z.infer<typeof ttsSynthesizeRequestSchema>;
