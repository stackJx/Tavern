import { z } from 'zod';
import { idSchema, nameSchema, timestamps } from './common.js';

export const personaInputSchema = z.object({
  owner_user_id: idSchema.nullable().default(null),
  name: nameSchema,
  avatar_path: z.string().nullable().default(null),
  description: z.string().default(''),
  is_default: z.boolean().default(false),
});
export const personaSchema = personaInputSchema.extend({ id: idSchema, ...timestamps });
export type Persona = z.infer<typeof personaSchema>;
