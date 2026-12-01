import { z } from 'zod';
import { idSchema, nameSchema, timestamps } from './common.js';

export const vaultScopeSchema = z.enum(['character', 'chat']);
export const vaultKindSchema = z.enum(['episode', 'fact', 'promise', 'relationship']);
export const vaultEntryInputSchema = z.object({
  character_id: idSchema,
  source_chat_id: idSchema.nullable().default(null),
  source_message_id: idSchema.nullable().default(null),
  scope: vaultScopeSchema.default('character'),
  kind: vaultKindSchema.default('episode'),
  title: nameSchema.max(300),
  content: z.string().trim().min(1).max(4000),
  keywords: z.array(z.string().trim().min(1).max(40)).max(24).default([]),
  importance: z.int().min(1).max(5).default(3),
  pinned: z.boolean().default(false),
});
export const vaultEntrySchema = vaultEntryInputSchema.extend({ id: idSchema, ...timestamps });

export const chatVaultConfigSchema = z.object({
  enabled: z.boolean().default(true),
  inherit_character_vault: z.boolean().default(true),
  max_recall_items: z.int().min(1).max(12).default(4),
  max_recall_tokens: z.int().min(100).max(2000).default(600),
  auto_extract_on_compact: z.boolean().default(true),
});

export const embeddingConfigSchema = z.object({
  enabled: z.boolean().default(false),
  type: z.enum(['openai_compatible', 'gemini']).default('openai_compatible'),
  base_url: z.string().trim().default('https://api.openai.com/v1'),
  api_key: z.string().trim().default(''),
  model: z.string().trim().default('text-embedding-3-small'),
});
export const publicEmbeddingConfigSchema = embeddingConfigSchema.omit({ api_key: true }).extend({
  has_api_key: z.boolean(),
  api_key_masked: z.string().nullable(),
});
export type VaultEntry = z.infer<typeof vaultEntrySchema>;
export type VaultEntryInput = z.infer<typeof vaultEntryInputSchema>;
export type ChatVaultConfig = z.infer<typeof chatVaultConfigSchema>;
export type EmbeddingConfig = z.infer<typeof embeddingConfigSchema>;
export type PublicEmbeddingConfig = z.infer<typeof publicEmbeddingConfigSchema>;
export interface VaultRecall {
  entry: VaultEntry;
  score: number;
  lexicalRank?: number;
  vectorRank?: number;
  reasons: ('pinned' | 'trigram' | 'keyword' | 'embedding')[];
  skipped?: 'token_budget' | 'item_limit';
}
