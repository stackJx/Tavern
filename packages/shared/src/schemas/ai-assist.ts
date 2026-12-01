import { z } from 'zod';
import { idSchema, nameSchema } from './common.js';
import { loreEntryInputSchema, lorePositionSchema } from './lorebook.js';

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

export const creatorKindSchema = z.enum(['character', 'lorebook']);
export const creatorLockableFieldSchema = z.enum([
  'name', 'description', 'personality', 'scenario', 'first_mes', 'alternate_greetings',
  'tags', 'system_prompt', 'post_history_instructions', 'lore_entries',
]);
export const creatorLoreEntrySchema = aiLoreEntrySchema.extend({ id: idSchema, selected: z.boolean().default(true) });
const characterFields = z.object({
  name: z.string().max(300),
  description: z.string().max(12000),
  personality: z.string().max(6000),
  scenario: z.string().max(6000),
  first_mes: z.string().max(8000),
  alternate_greetings: z.array(z.string().max(8000)).max(8),
  tags: z.array(z.string().max(100)).max(16),
  system_prompt: z.string().max(6000),
  post_history_instructions: z.string().max(6000),
});
export const creatorCharacterDraftSchema = characterFields.extend({
  name: characterFields.shape.name.default(''),
  description: characterFields.shape.description.default(''),
  personality: characterFields.shape.personality.default(''),
  scenario: characterFields.shape.scenario.default(''),
  first_mes: characterFields.shape.first_mes.default(''),
  alternate_greetings: characterFields.shape.alternate_greetings.default([]),
  tags: characterFields.shape.tags.default([]),
  system_prompt: characterFields.shape.system_prompt.default(''),
  post_history_instructions: characterFields.shape.post_history_instructions.default(''),
  lore_entries: z.array(creatorLoreEntrySchema).max(16).default([]),
});
export const creatorLorebookDraftSchema = z.object({ entries: z.array(creatorLoreEntrySchema).max(24).default([]) });
const creatorDraftSchema = z.union([creatorCharacterDraftSchema.strict(), creatorLorebookDraftSchema.strict()]);
export const creatorLoreOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), entry: aiLoreEntrySchema }),
  z.object({ op: z.literal('update'), id: idSchema, entry: aiLoreEntrySchema.partial().extend({ position: lorePositionSchema.optional() }) }),
  z.object({ op: z.literal('remove'), id: idSchema }),
  z.object({ op: z.literal('replace_all'), entries: z.array(aiLoreEntrySchema).max(16) }),
]);
export const creatorDraftPatchSchema = z.object({
  patch: characterFields.partial().strict().optional(),
  lore_ops: z.array(creatorLoreOpSchema).max(20).optional(),
}).strict();
const creatorSettings = z.object({
  title: z.string().trim().min(1).max(300),
  language: z.enum(['zh', 'en']),
  provider_id: idSchema.nullable(),
  model_override: z.string().trim().max(300).nullable(),
  with_lorebook: z.boolean(),
});
export const aiCreatorCreateSessionSchema = creatorSettings.partial().extend({
  kind: creatorKindSchema, seed_character_id: idSchema.optional(), target_lorebook_id: idSchema.optional(),
});
export const aiCreatorUpdateSessionSchema = creatorSettings.partial().extend({
  locked_fields: z.array(creatorLockableFieldSchema).max(10).optional(), current_draft: z.unknown().optional(),
});
export const aiCreatorTurnStreamRequestSchema = aiCreatorUpdateSessionSchema.pick({
  locked_fields: true, current_draft: true, provider_id: true, model_override: true,
}).extend({ content: z.string().trim().min(1).max(4000) });
const sessionBase = creatorSettings.extend({
  id: idSchema, owner_user_id: idSchema.nullable(), draft_art_path: z.string().nullable().default(null),
  target_character_id: idSchema.nullable(), target_lorebook_id: idSchema.nullable(),
  locked_fields: z.array(creatorLockableFieldSchema),
  status: z.enum(['draft', 'saved']), created_at: z.string(), updated_at: z.string(),
});
const characterSession = sessionBase.extend({ kind: z.literal('character'), current_draft: creatorCharacterDraftSchema });
const lorebookSession = sessionBase.extend({ kind: z.literal('lorebook'), current_draft: creatorLorebookDraftSchema });
export const aiCreatorSessionSchema = z.discriminatedUnion('kind', [characterSession, lorebookSession]);
export const aiCreatorTurnSchema = z.object({
  id: idSchema, session_id: idSchema, seq: z.int().positive(), role: z.enum(['user', 'assistant']),
  content: z.string(), draft_snapshot: creatorDraftSchema.nullable(),
  changed_fields: z.array(creatorLockableFieldSchema), created_at: z.string(),
});
export const aiCreatorSessionDetailSchema = z.discriminatedUnion('kind', [
  characterSession.extend({ turns: z.array(aiCreatorTurnSchema) }),
  lorebookSession.extend({ turns: z.array(aiCreatorTurnSchema) }),
]);

export type CreatorKind = z.infer<typeof creatorKindSchema>;
export type CreatorLockableField = z.infer<typeof creatorLockableFieldSchema>;
export type CreatorCharacterDraft = z.infer<typeof creatorCharacterDraftSchema>;
export type CreatorLorebookDraft = z.infer<typeof creatorLorebookDraftSchema>;
export type CreatorDraft = z.infer<typeof creatorDraftSchema>;
export type CreatorLoreEntry = z.infer<typeof creatorLoreEntrySchema>;
export type CreatorLoreOp = z.infer<typeof creatorLoreOpSchema>;
export type CreatorDraftPatch = z.infer<typeof creatorDraftPatchSchema>;
export type AiCreatorSession = z.infer<typeof aiCreatorSessionSchema>;
export type AiCreatorSessionDetail = z.infer<typeof aiCreatorSessionDetailSchema>;
export type AiCreatorTurn = z.infer<typeof aiCreatorTurnSchema>;
export type AiCreatorSseEvents = {
  start: { userTurnId: string; assistantTurnId: string };
  reasoning: { text: string };
  delta: { text: string };
  draft_updating: { active: true };
  draft: { draft: CreatorDraft; changedFields: CreatorLockableField[]; warning?: string };
  done: { turn: AiCreatorTurn; session: AiCreatorSession };
  error: { code: string; message: string };
};
export type AiCreatorCreateSessionInput = z.input<typeof aiCreatorCreateSessionSchema>;
export type AiCreatorUpdateSessionInput = z.input<typeof aiCreatorUpdateSessionSchema>;
export type AiCreatorTurnStreamInput = z.input<typeof aiCreatorTurnStreamRequestSchema>;
