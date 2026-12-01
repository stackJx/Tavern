import { z } from 'zod';

export const idSchema = z.string().min(1);
export const nameSchema = z.string().trim().min(1);
export const roleSchema = z.enum(['system', 'user', 'assistant']);
export const extensionsSchema = z.record(z.string(), z.unknown());
export const timestamps = { created_at: z.string(), updated_at: z.string() };
export type Role = z.infer<typeof roleSchema>;
