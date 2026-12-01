import type { Character, Chat, Lorebook } from '@tavern/shared';
import { playerCard } from './player-display';
import { apiPath, json, segment, upload } from './client';

export type CharacterListItem = Character & { first_mes_excerpt: string; lorebook_count: number };
export type CharacterDetail = Character & { bound_lorebook_ids: string[]; lorebooks: Lorebook[]; chats: Chat[] };
const path = (id: string) => '/characters/' + segment(id);
export const charactersApi = {
  list: () => json<CharacterListItem[]>('/characters').then((cards) => cards.map((card) =>
    'description' in card ? card : { ...playerCard(card), first_mes_excerpt: '', lorebook_count: 0 })),
  get: (id: string) => json<CharacterDetail>(path(id)),
  create: (input: object) => json<CharacterDetail>('/characters', 'POST', input),
  update: (id: string, input: Partial<CharacterDetail>) => json<CharacterDetail>(path(id), 'PATCH', input),
  remove: (id: string) => json(path(id), 'DELETE'),
  import: (file: File) => upload<CharacterDetail>('/characters/import', file),
  avatar: (id: string, file: File) => upload<CharacterDetail>(path(id) + '/avatar', file),
  exportUrl: (id: string, format: 'json' | 'png') => apiPath(path(id) + '/export?format=' + format),
};
