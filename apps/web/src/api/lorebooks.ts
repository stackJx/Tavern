import type { AiLoreEntry, BatchDeleteResult, ImagePromptDialect, LorebookDeleteImpact, WorldArtGenerateInput, WorldArtPromptInput, WorldArtDeleteInput, Lorebook, LorebookWithEntries, LoreEntry, LoreTrace } from '@tavern/shared';
import { apiPath, json, segment, upload } from './client';

export type LorebookListItem = Lorebook & { entry_count: number; is_embedded: boolean };
const path = (id: string) => '/lorebooks/' + segment(id);
const entryPath = (id: string, entry: string) => path(id) + '/entries/' + segment(entry);
export const lorebooksApi = {
  list: () => json<LorebookListItem[]>('/lorebooks'),
  get: (id: string) => json<LorebookWithEntries>(path(id)),
  create: (input: Partial<Lorebook>) => json<LorebookWithEntries>('/lorebooks', 'POST', input),
  update: (id: string, input: Partial<Lorebook>) => json<LorebookWithEntries>(path(id), 'PATCH', input),
  deleteImpact: (id: string) => json<LorebookDeleteImpact>(path(id) + '/delete-impact'),
  batchDelete: (ids: string[]) => json<BatchDeleteResult>('/lorebooks/batch-delete', 'POST', { ids }),
  batchDeleteEntries: (id: string, ids: string[]) => json<BatchDeleteResult>(path(id) + '/entries/batch-delete', 'POST', { ids }),
  remove: (id: string) => json(path(id), 'DELETE'),
  artPrompt: (id: string, input: WorldArtPromptInput, signal?: AbortSignal) =>
    json<{ prompt: string; change_note?: string; fallback: boolean; dialect?: ImagePromptDialect; negative_prompt?: string }>(
      path(id) + '/art/prompt', 'POST', input, signal),
  generateArt: (id: string, input: WorldArtGenerateInput, signal?: AbortSignal) =>
    json<{ lorebook: LorebookWithEntries; asset_path: string; prompt: string; fallback: boolean; dialect?: ImagePromptDialect; negative_prompt?: string }>(
      path(id) + '/art/generate', 'POST', input, signal),
  uploadArt: (id: string, data: FormData) => json<{ lorebook: LorebookWithEntries; asset_path: string }>(path(id) + '/art/upload', 'POST', data),
  deleteArt: (id: string, input: WorldArtDeleteInput) => json<LorebookWithEntries>(path(id) + '/art', 'DELETE', input),
  promoteBackground: (id: string, asset_path: string) => json<{ name: string; path: string }>(
    path(id) + '/art/promote-background', 'POST', { asset_path }),
  import: (file: File) => upload<LorebookWithEntries>('/lorebooks/import', file),
  exportUrl: (id: string) => apiPath(path(id) + '/export'),
  addEntries: (id: string, entries: AiLoreEntry[]) => json<LoreEntry[]>(path(id) + '/entries/batch', 'POST', { entries }),
  addEntry: (id: string, entry: Partial<LoreEntry>) => json<LoreEntry>(path(id) + '/entries', 'POST', entry),
  updateEntry: (id: string, entryId: string, entry: Partial<LoreEntry>) => json<LoreEntry>(entryPath(id, entryId), 'PATCH', entry),
  removeEntry: (id: string, entryId: string) => json(entryPath(id, entryId), 'DELETE'),
  test: (id: string, messages: string[]) => json<LoreTrace>(path(id) + '/test', 'POST', { messages }),
};
