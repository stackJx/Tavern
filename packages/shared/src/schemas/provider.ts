import { z } from 'zod';
import { idSchema, nameSchema, timestamps } from './common.js';

export const providerTypeSchema = z.enum(['openai_compatible', 'anthropic', 'gemini']);
const baseUrlSchema = z.url({ protocol: /^https?$/ }).refine((value) => {
  // Refinements may run even after URL format validation failed; never turn bad input into a 500.
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}, 'Base URL must not contain credentials, query parameters, or a fragment');
const headerName = z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);
const headerValue = z.string().refine((value) => /^[\x20-\x7e]*$/.test(value), 'Invalid header value');
export const providerInputSchema = z.object({
  exposed_to_players: z.boolean().default(true),
  allowed_models: z.array(z.string().trim().min(1).max(512)).max(5000).default([]),
  name: nameSchema,
  type: providerTypeSchema,
  base_url: baseUrlSchema,
  api_key: z.string().trim().refine((value) => /^[\x21-\x7e]*$/.test(value), 'Invalid API key').default(''),
  default_model: z.string().trim().default(''),
  // Optional in the DTO for older clients/backups; omitted means upstream defaults.
  qwen_thinking_mode: z.enum(['auto', 'enabled', 'disabled']).default('auto').optional(),
  qwen_thinking_transport: z.enum(['native', 'chat_template']).default('chat_template').optional(),
  extra_headers: z.record(headerName, headerValue).default({}),
  is_default: z.boolean().default(false),
});
export const providerModelInfoSchema = z.object({
  id: z.string().trim().min(1).max(512),
  name: z.string().trim().min(1).max(512).optional(),
  context_window: z.int().positive().optional(),
  max_output_tokens: z.int().positive().optional(),
  supports_reasoning: z.boolean().optional(),
  supports_vision: z.boolean().optional(),
  source: z.enum(['api', 'catalog']),
});
export type ProviderModelInfo = z.infer<typeof providerModelInfoSchema>;

export const providerDiscoverySchema = providerInputSchema.pick({
  type: true, base_url: true, api_key: true, extra_headers: true,
}).extend({ name: nameSchema.optional() }).partial().extend({ provider_id: idSchema.optional() });

export const providerSchema = providerInputSchema.extend({
  id: idSchema, models_cache: z.array(z.string()), models_meta: z.array(providerModelInfoSchema).default([]), ...timestamps,
});
export const publicProviderSchema = providerSchema.omit({ api_key: true, extra_headers: true }).extend({
  has_api_key: z.boolean(),
  api_key_masked: z.string().nullable(),
  extra_header_names: z.array(z.string()),
});
export type ProviderConfig = z.infer<typeof providerSchema>;
export type PublicProvider = z.infer<typeof publicProviderSchema>;
export type ProviderType = z.infer<typeof providerTypeSchema>;

export { PROVIDER_TEMPLATES } from '../constants/provider-templates.js';
