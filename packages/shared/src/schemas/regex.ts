import { z } from 'zod';
import { extensionsSchema, idSchema, nameSchema, timestamps } from './common.js';

export const regexScopeSchema = z.enum(['global', 'character']);

export const regexScriptInputSchema = z.object({
  name: nameSchema,
  scope: regexScopeSchema.default('global'),
  character_id: idSchema.nullable().default(null),
  find_regex: z.string().min(1),
  replace_string: z.string().default(''),
  trim_strings: z.array(z.string()).default([]),
  apply_to_user: z.boolean().default(false),
  apply_to_ai: z.boolean().default(true),
  apply_to_display: z.boolean().default(true),
  apply_to_prompt: z.boolean().default(false),
  min_depth: z.int().nonnegative().nullable().default(null),
  max_depth: z.int().nonnegative().nullable().default(null),
  enabled: z.boolean().default(true),
  sort_order: z.int().default(100),
  extensions: extensionsSchema.default({}),
}).refine((v) => v.scope === 'global' ? v.character_id === null : Boolean(v.character_id), {
  message: 'Character-scoped regex requires character_id',
});

export const regexScriptSchema = regexScriptInputSchema.safeExtend({ id: idSchema, ...timestamps });

export const regexTestRequestSchema = z.object({
  sample: z.string(),
  role: z.enum(['user', 'assistant']).default('assistant'),
  depth: z.int().nonnegative().default(0),
  find_regex: z.string().min(1),
  replace_string: z.string().default(''),
  trim_strings: z.array(z.string()).default([]),
  apply_to_user: z.boolean().default(false),
  apply_to_ai: z.boolean().default(true),
  min_depth: z.int().nonnegative().nullable().default(null),
  max_depth: z.int().nonnegative().nullable().default(null),
});

export type RegexScriptInput = z.infer<typeof regexScriptInputSchema>;
export type RegexScript = z.infer<typeof regexScriptSchema>;
export type RegexTestRequest = z.infer<typeof regexTestRequestSchema>;
