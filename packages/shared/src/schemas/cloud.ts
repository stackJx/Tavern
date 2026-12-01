import { z } from 'zod';
import { idSchema, nameSchema, timestamps } from './common.js';
import { characterSchema } from './character.js';

export const userRoleSchema = z.enum(['admin', 'player']);
export const userStatusSchema = z.enum(['active', 'disabled']);
const quotaLimit = z.int().min(0).max(100_000_000);
export const publicUserSchema = z.object({
  id: idSchema, username: z.string(), display_name: nameSchema,
  role: userRoleSchema, status: userStatusSchema,
  daily_message_limit: quotaLimit.nullable(), daily_token_limit: quotaLimit.nullable(), ...timestamps,
});
const username = z.string().trim().regex(/^[a-zA-Z0-9_.-]{3,32}$/).transform((value) => value.toLowerCase());
export const loginSchema = z.object({ username, password: z.string().min(8).max(128) });
export const registerSchema = loginSchema.extend({
  display_name: nameSchema.max(80), invite_code: z.string().trim().max(80).optional(),
});
export const playerCharacterSchema = characterSchema.pick({
  id: true, name: true, spec: true, avatar_path: true, tags: true, creator: true, character_version: true,
  creator_notes: true, first_mes: true, alternate_greetings: true, is_protected: true, is_published: true,
  created_at: true, updated_at: true,
}).extend({ assets: z.array(z.object({ type: z.string(), uri: z.string(), name: z.string(), ext: z.string().optional() })) });
export const playerModelOptionSchema = z.object({
  providerId: idSchema, providerLabel: z.string(), modelId: z.string(), modelName: z.string(),
  context_window: z.int().positive().optional(), max_output_tokens: z.int().positive().optional(), supports_reasoning: z.boolean().default(false),
});
export const quotaStatusSchema = z.object({
  date_utc: z.string(), messages_used: quotaLimit, daily_message_limit: quotaLimit, tokens_used: quotaLimit, daily_token_limit: quotaLimit,
});
export const cloudSettingsSchema = z.object({
  allow_open_registration: z.boolean().default(false),
  default_daily_message_limit: quotaLimit.default(80),
  default_daily_token_limit: quotaLimit.default(200000),
  hide_reasoning_for_players: z.boolean().default(true),
});
export const userAdminPatchSchema = publicUserSchema.pick({
  status: true, daily_message_limit: true, daily_token_limit: true,
}).partial().strict();
export type PublicUser = z.infer<typeof publicUserSchema>;
export type PlayerCharacter = z.infer<typeof playerCharacterSchema>;
export type PlayerModelOption = z.infer<typeof playerModelOptionSchema>;
export type QuotaStatus = z.infer<typeof quotaStatusSchema>;
export type CloudSettings = z.infer<typeof cloudSettingsSchema>;
