import type { AiLoreEntry, Lorebook, LorebookWithEntries, LoreEntry, LoreTrace } from '@tavern/shared';
import { apiPath, json, segment, upload } from './client';

export type LorebookListItem = Lorebook & { entry_count: number; is_embedded: boolean };
const path = (id: string) => '/lorebooks/' + segment(id);
const entryPath = (id: string, entry: string) => path(id) + '/entries/' + segment(entry);
export const lorebooksApi = {
  list: () => json<LorebookListItem[]>('/lorebooks'),
  get: (id: string) => json<LorebookWithEntries>(path(id)),
  create: (input: Partial<Lorebook>) => json<LorebookWithEntries>('/lorebooks', 'POST', input),
  update: (id: string, input: Partial<Lorebook>) => json<LorebookWithEntries>(path(id), 'PATCH', input),
  remove: (id: string) => json(path(id), 'DELETE'),
  import: (file: File) => upload<LorebookWithEntries>('/lorebooks/import', file),
  exportUrl: (id: string) => apiPath(path(id) + '/export'),
  addEntries: (id: string, entries: AiLoreEntry[]) => json<LoreEntry[]>(path(id) + '/entries/batch', 'POST', { entries }),
  addEntry: (id: string, entry: Partial<LoreEntry>) => json<LoreEntry>(path(id) + '/entries', 'POST', entry),
  updateEntry: (id: string, entryId: string, entry: Partial<LoreEntry>) => json<LoreEntry>(entryPath(id, entryId), 'PATCH', entry),
  removeEntry: (id: string, entryId: string) => json(entryPath(id, entryId), 'DELETE'),
  test: (id: string, messages: string[]) => json<LoreTrace>(path(id) + '/test', 'POST', { messages }),
};
