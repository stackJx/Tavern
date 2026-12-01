import { z } from 'zod';
import { idSchema, nameSchema } from './common.js';
import { loreEntryInputSchema } from './lorebook.js';

const model = {
  language: z.enum(['zh', 'en']).default('zh'),
  provider_id: idSchema.optional(),
  chat_id: idSchema.optional(),
  model_override: z.string().trim().optional(),
};
export const aiGenerateCharacterRequestSchema = z.object({
  ...model, idea: z.string().trim().min(2).max(2000),
  style: z.string().trim().max(2000).default(''), with_lorebook: z.boolean().default(true),
});
export const aiGenerateLorebookRequestSchema = z.object({
  ...model, topic: z.string().trim().min(2).max(2000), character_id: idSchema.optional(), count: z.int().min(1).max(10).default(5),
});
export const aiLoreEntrySchema = loreEntryInputSchema.pick({ name: true, keys: true, content: true, position: true }).extend({
  name: nameSchema, keys: z.array(z.string().trim().min(1).max(100)).min(1).max(15), content: z.string().trim().min(1).max(6000),
});
export const aiCharacterDraftSchema = z.object({
  name: nameSchema, description: z.string().trim().min(1).max(12000), personality: z.string().trim().min(1).max(6000),
  scenario: z.string().trim().min(1).max(6000), first_mes: z.string().trim().min(1).max(8000),
  alternate_greetings: z.array(z.string().max(8000)).max(8).default([]),
  tags: z.array(z.string().max(100)).max(16).default([]), lore_entries: z.array(aiLoreEntrySchema).max(10).default([]),
});
export type AiCharacterDraft = z.infer<typeof aiCharacterDraftSchema>;
export type AiLoreEntry = z.infer<typeof aiLoreEntrySchema>;
