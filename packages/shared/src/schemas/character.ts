import { z } from 'zod';
import { extensionsSchema, idSchema, nameSchema, timestamps } from './common.js';

import { characterVoiceConfigSchema } from './tts.js';
import { characterStateConfigSchema } from './state.js';

const cardFields = {
  name: nameSchema,
  description: z.string().default(''),
  personality: z.string().default(''),
  scenario: z.string().default(''),
  first_mes: z.string().default(''),
  mes_example: z.string().default(''),
  creator_notes: z.string().default(''),
  system_prompt: z.string().default(''),
  post_history_instructions: z.string().default(''),
  alternate_greetings: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  creator: z.string().default(''),
  character_version: z.string().default(''),
  extensions: extensionsSchema.default({}),
};

export const cardAssetSchema = z.looseObject({
  type: z.string(),
  uri: z.string(),
  name: z.string(),
  ext: z.string().optional(),
});
export const visualAnchorMaxLength = 600;

const cardV2Data = z.looseObject({ ...cardFields, character_book: z.looseObject({}).optional() });
export const cardV2Schema = z.object({
  spec: z.literal('chara_card_v2'),
  spec_version: z.string().default('2.0'),
  data: cardV2Data,
});
export const cardV3Schema = z.object({
  spec: z.literal('chara_card_v3'),
  spec_version: z.string().default('3.0'),
  data: cardV2Data.extend({ assets: z.array(cardAssetSchema).default([]) }),
});

export const characterInputSchema = z.object({
  ...cardFields,
  is_protected: z.boolean().default(true),
  is_published: z.boolean().default(true),
  hide_reasoning_for_players: z.boolean().default(true),
  voice_config: characterVoiceConfigSchema.default(() => characterVoiceConfigSchema.parse({})),
  state_config: characterStateConfigSchema.default(() => characterStateConfigSchema.parse({})),
  spec: z.enum(['chara_card_v1', 'chara_card_v2', 'chara_card_v3', 'custom']).default('custom'),
  avatar_path: z.string().nullable().default(null),
  assets: z.array(cardAssetSchema).default([]),
  embedded_lorebook_id: idSchema.nullable().default(null),
});
export const characterSchema = characterInputSchema.extend({ id: idSchema, ...timestamps });
export type Character = z.infer<typeof characterSchema>;
export type CharacterInput = z.output<typeof characterInputSchema>;
export type CardAsset = z.infer<typeof cardAssetSchema>;
