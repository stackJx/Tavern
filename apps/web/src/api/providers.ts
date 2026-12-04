import type { ProviderConfig, ProviderModelInfo, PublicProvider } from '@tavern/shared';
import { json, segment } from './client';

export type ProviderFields = Pick<ProviderConfig, 'name' | 'type' | 'base_url' | 'api_key' | 'default_model' | 'is_default'> & { qwen_thinking_mode?: ProviderConfig['qwen_thinking_mode']; qwen_thinking_transport?: ProviderConfig['qwen_thinking_transport']; extra_headers?: Record<string, string>; models_meta?: ProviderModelInfo[]; exposed_to_players?: boolean; allowed_models?: string[] };
export type DiscoveryFields = Partial<Pick<ProviderFields, 'type' | 'base_url' | 'api_key' | 'extra_headers'>> & { provider_id?: string };
export type DiscoveryResult = { ok: boolean; latencyMs: number; models: ProviderModelInfo[] };
const path = (id: string) => '/providers/' + segment(id);
export const providersApi = {
  discover: (input: DiscoveryFields, signal?: AbortSignal) => json<DiscoveryResult>('/providers/discover', 'POST', input, signal),
  list: () => json<PublicProvider[]>('/providers'),
  create: (input: ProviderFields) => json<PublicProvider>('/providers', 'POST', input),
  update: (id: string, input: Partial<ProviderFields>) => json<PublicProvider>(path(id), 'PATCH', input),
  remove: (id: string) => json(path(id), 'DELETE'),
  models: (id: string) => json<{ models: string[] }>(path(id) + '/models'),
  test: (id: string) => json<{ ok: boolean; latencyMs: number; message: string }>(path(id) + '/test', 'POST'),
};
