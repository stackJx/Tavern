import { z } from 'zod';
import { extensionsSchema, idSchema, nameSchema, roleSchema, timestamps } from './common.js';

export const lorePositionSchema = z.enum(['top', 'before_char', 'after_char', 'bottom', 'at_depth']);
export const selectiveLogicSchema = z.enum(['and_any', 'not_all', 'not_any', 'and_all']);
export const lorebookInputSchema = z.object({
  is_protected: z.boolean().default(true),
  name: nameSchema,
  description: z.string().default(''),
  scan_depth: z.int().nonnegative().default(4),
  token_budget: z.int().nonnegative().default(2048),
  recursive_scanning: z.boolean().default(false),
  max_recursion_steps: z.int().nonnegative().default(3),
  is_global: z.boolean().default(false),
  extensions: extensionsSchema.default({}),
});
export const lorebookAssetSchema = z.object({
  id: idSchema, title: z.string().trim().min(1).max(120).default('世界场景'),
  prompt: z.string().max(4000).default(''), style: z.string().max(60).default('anime'),
  aspect_ratio: z.enum(['1:1', '3:4', '16:9']).default('16:9'),
  asset_path: z.string().min(1), created_at: z.string(),
});
export const lorebookSchema = lorebookInputSchema.extend({
  id: idSchema, ...timestamps, cover_path: z.string().nullable().default(null),
  assets: z.array(lorebookAssetSchema).default([]),
});
export const loreEntryInputSchema = z.object({
  uid: z.int().nonnegative().default(0),
  name: z.string().default(''),
  comment: z.string().default(''),
  keys: z.array(z.string()).default([]),
  secondary_keys: z.array(z.string()).default([]),
  content: z.string().default(''),
  enabled: z.boolean().default(true),
  constant: z.boolean().default(false),
  selective: z.boolean().default(true),
  selective_logic: selectiveLogicSchema.default('and_any'),
  use_regex: z.boolean().default(false),
  case_sensitive: z.boolean().default(false),
  insertion_order: z.int().default(100),
  priority: z.int().default(100),
  position: lorePositionSchema.default('after_char'),
  depth: z.int().nonnegative().default(4),
  role: roleSchema.default('system'),
  exclude_recursion: z.boolean().default(false),
  prevent_recursion: z.boolean().default(false),
  extensions: extensionsSchema.default({}),
});
export const loreEntrySchema = loreEntryInputSchema.extend({
  id: idSchema,
  lorebook_id: idSchema,
  image_path: z.string().nullable().default(null),
  ...timestamps,
});
export type LorebookAsset = z.infer<typeof lorebookAssetSchema>;
export type Lorebook = z.infer<typeof lorebookSchema>;
export type LoreEntry = z.infer<typeof loreEntrySchema>;
export type LorePosition = z.infer<typeof lorePositionSchema>;
export type SelectiveLogic = z.infer<typeof selectiveLogicSchema>;
export type LorebookWithEntries = Lorebook & { entries: LoreEntry[] };

export interface LoreHit {
  entry: LoreEntry;
  matchedKeys: string[];
  matchedSecondaryKeys: string[];
  recursionStep: number;
  tokens: number;
}

export interface LoreWarning {
  lorebookId: string;
  entryId: string;
  key: string;
  message: string;
}

export interface LoreTrace {
  buckets: Record<LorePosition, LoreEntry[]>;
  triggeredEntries: LoreHit[];
  droppedEntries: LoreHit[];
  warnings: LoreWarning[];
  totalTokens: number;
}

export const loreTestRequestSchema = z.object({ messages: z.array(z.string()) });
