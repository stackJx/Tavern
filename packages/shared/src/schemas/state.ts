import { z } from 'zod';
import { idSchema } from './common.js';

export const stateFieldTypeSchema = z.enum(['number', 'string', 'boolean', 'enum', 'list']);
export const stateValueSchema = z.union([z.number(), z.string(), z.boolean(), z.array(z.string())]);
export const stateFieldSchema = z.object({
  key: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,47}$/),
  label: z.string().min(1).max(40),
  type: stateFieldTypeSchema,
  default_value: stateValueSchema,
  min: z.number().optional(),
  max: z.number().optional(),
  max_delta: z.number().positive().optional(),
  unit: z.string().max(12).optional(),
  display: z.enum(['number', 'bar', 'badge', 'hidden']).default('number'),
  options: z.array(z.string()).default([]),
  description: z.string().max(200).default(''),
}).refine(({ min, max }) => min === undefined || max === undefined || min <= max, {
  message: 'Minimum must be at most the maximum', path: ['max'],
});

export const characterStateConfigSchema = z.object({
  mode: z.enum(['none', 'declarative', 'sandbox']).default('none'),
  fields: z.array(stateFieldSchema).max(32).default([]),
  update_instruction: z.string().default(''),
  sandbox_html: z.string().default(''),
  hide_state_block: z.boolean().default(true),
  hud_position: z.enum(['top', 'drawer']).default('top'),
}).refine(({ fields }) => new Set(fields.map(({ key }) => key)).size === fields.length, {
  message: 'State field keys must be unique', path: ['fields'],
});

export const statePatchOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set'), key: z.string(), value: stateValueSchema }),
  z.object({ op: z.literal('add'), key: z.string(), value: z.number() }),
  z.object({ op: z.literal('sub'), key: z.string(), value: z.number() }),
  z.object({ op: z.literal('push'), key: z.string(), value: z.string() }),
  z.object({ op: z.literal('remove'), key: z.string(), value: z.string() }),
]);

export const messageStateSchema = z.object({
  message_id: idSchema,
  swipe_index: z.int().nonnegative(),
  chat_id: idSchema,
  state: z.record(z.string(), z.unknown()),
  delta: z.record(z.string(), z.unknown()),
  errors: z.array(z.string()),
  source: z.enum(['initial', 'auto', 'manual']),
  updated_at: z.string(),
});

export type StateValue = z.infer<typeof stateValueSchema>;
export type StateField = z.infer<typeof stateFieldSchema>;
export type CharacterStateConfig = z.infer<typeof characterStateConfigSchema>;
export type StatePatchOp = z.infer<typeof statePatchOpSchema>;
export type MessageState = z.infer<typeof messageStateSchema>;
