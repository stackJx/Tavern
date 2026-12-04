import type { BatchDeleteCharactersInput, BatchDeleteResult, Character, CharacterDeleteImpact, CharacterArtGenerateInput, CharacterArtPromptInput, Chat, ImagePromptDialect, Lorebook } from '@tavern/shared';
import { VISUAL_ANCHOR_MAX_LENGTH } from '../lib/defaults';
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
  async saveVisualAnchor(id: string, text: string) {
    const { extensions } = await charactersApi.get(id);
    return charactersApi.update(id, { extensions: { ...extensions, tavern_visual_anchor: text.trim().slice(0, VISUAL_ANCHOR_MAX_LENGTH) } });
  },
  deleteImpact: (id: string, signal?: AbortSignal) => json<CharacterDeleteImpact>(path(id) + '/delete-impact', 'GET', undefined, signal),
  remove: (id: string, options?: { force: boolean; deleteEmbeddedLorebook: boolean }) =>
    json(path(id) + (options ? '?' + new URLSearchParams({
      force: String(options.force), deleteEmbeddedLorebook: String(options.deleteEmbeddedLorebook),
    }) : ''), 'DELETE'),
  batchDelete: (input: BatchDeleteCharactersInput) => json<BatchDeleteResult>('/characters/batch-delete', 'POST', input),
  artPrompt: (id: string, input: CharacterArtPromptInput, signal?: AbortSignal) =>
    json<{ prompt: string; change_note?: string; fallback: boolean; dialect?: ImagePromptDialect; negative_prompt?: string; extracted_anchor?: string }>(
      path(id) + '/art/prompt', 'POST', input, signal),
  generateArt: (id: string, input: CharacterArtGenerateInput, signal?: AbortSignal) =>
    json<{
      character: CharacterDetail;
      asset: { uri: string; asset_path: string; prompt: string };
      fallback: boolean;
      dialect?: ImagePromptDialect;
      negative_prompt?: string;
      extracted_anchor?: string;
    }>(path(id) + '/art/generate', 'POST', input, signal),
  avatarFromAsset: (id: string, uri: string) => json<CharacterDetail>(path(id) + '/avatar-from-asset', 'POST', { uri }),
  deleteAsset: (id: string, uri: string) => json<CharacterDetail>(path(id) + '/assets', 'DELETE', { uri }),
  import: (file: File) => upload<CharacterDetail>('/characters/import', file),
  avatar: (id: string, file: File) => upload<CharacterDetail>(path(id) + '/avatar', file),
  exportUrl: (id: string, format: 'json' | 'png') => apiPath(path(id) + '/export?format=' + format),
};
