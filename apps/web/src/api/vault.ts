import type { EmbeddingConfig, PublicEmbeddingConfig, VaultEntry, VaultEntryInput, VaultRecall } from '@tavern/shared';
import { json, segment } from './client';

export const vaultApi = {
  list: (filter: { characterId: string; q?: string; kind?: VaultEntry['kind'] }, signal?: AbortSignal) => {
    const query = new URLSearchParams({ characterId: filter.characterId });
    if (filter.q) query.set('q', filter.q);
    if (filter.kind) query.set('kind', filter.kind);
    return json<VaultEntry[]>('/vault?' + query, 'GET', undefined, signal);
  },
  create: (input: Partial<VaultEntryInput>) => json<VaultEntry>('/vault', 'POST', input),
  update: (id: string, input: Partial<VaultEntryInput>) => json<VaultEntry>('/vault/' + segment(id), 'PATCH', input),
  remove: (id: string) => json('/vault/' + segment(id), 'DELETE'),
  extract: (id: string) => json<{ entries: VaultEntry[] }>('/chats/' + segment(id) + '/vault/extract', 'POST', {}),
  test: (id: string, text: string) => json<{ enabled: boolean; content: string; matches: VaultRecall[] }>(
    '/chats/' + segment(id) + '/vault/test-recall', 'POST', { text }),
  embedding: () => json<PublicEmbeddingConfig>('/settings/embedding'),
  saveEmbedding: (fields: Partial<EmbeddingConfig>) => json<PublicEmbeddingConfig>('/settings/embedding', 'PUT', fields),
};
