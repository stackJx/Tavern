import { z } from 'zod';
import { idSchema } from './common.js';
import {
  aiCreatorTurnStreamRequestSchema, creatorCharacterDraftSchema, creatorLorebookDraftSchema,
  creatorLockableFieldSchema,
} from './ai-assist.js';

export const creatorJobStatusSchema = z.enum([
  'queued', 'running', 'cancelling', 'completed', 'conflict', 'failed', 'cancelled', 'interrupted',
]);
export const creatorJobRequestSchema = aiCreatorTurnStreamRequestSchema.extend({
  request_id: z.string().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/),
});
export const creatorJobApplyRequestSchema = z.object({ expected_revision: z.string().regex(/^[a-f0-9]{64}$/) });
export const creatorJobSchema = z.object({
  id: idSchema,
  session_id: idSchema,
  request_id: z.string(),
  status: creatorJobStatusSchema,
  phase: z.string(),
  text: z.string(),
  reasoning: z.string(),
  warning: z.string().nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  result: z.object({
    draft: z.union([creatorCharacterDraftSchema.strict(), creatorLorebookDraftSchema.strict()]),
    changedFields: z.array(creatorLockableFieldSchema),
  }).nullable(),
  applied: z.boolean(),
  base_revision: z.string(),
  current_revision: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type CreatorJob = z.infer<typeof creatorJobSchema>;
export type CreatorJobStatus = z.infer<typeof creatorJobStatusSchema>;
export type CreatorJobInput = z.input<typeof creatorJobRequestSchema>;
export type CreatorJobApplyInput = z.input<typeof creatorJobApplyRequestSchema>;
