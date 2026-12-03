import type {
  AiCreatorSession, AiCreatorSessionDetail, AiCreatorSseEvents, Character, CreatorKind, ImagePromptDialect, LorebookWithEntries,
  CreatorDraftArtGenerateInput, CreatorDraftArtPromptInput, AiCreatorCreateSessionInput, AiCreatorTurnStreamInput, AiCreatorUpdateSessionInput,
} from '@tavern/shared';
import { consumeEvents, json, segment } from './client';
import type { EventFrame } from './client';

const sessions = '/ai-assist/sessions';
const path = (id: string) => sessions + '/' + segment(id);
export const aiCreatorApi = {
  list: (kind: CreatorKind) => json<AiCreatorSession[]>(sessions + '?kind=' + kind),
  create: (input: AiCreatorCreateSessionInput) => json<AiCreatorSession>(sessions, 'POST', input),
  get: (id: string, signal?: AbortSignal) => json<AiCreatorSessionDetail & { generation_active: boolean }>(path(id), 'GET', undefined, signal),
  generation: (id: string, signal?: AbortSignal) => json<{ active: boolean; cancelling: boolean }>(path(id) + '/generation', 'GET', undefined, signal),
  update: (id: string, input: AiCreatorUpdateSessionInput) => json<AiCreatorSession>(path(id), 'PATCH', input),
  remove: (id: string) => json<{ ok: true }>(path(id), 'DELETE'),
  revert: (id: string, turnId: string) => json<AiCreatorSession>(path(id) + '/revert', 'POST', { turnId }),
  apply: (id: string) => json<{ session: AiCreatorSession; character?: Character; lorebook?: LorebookWithEntries }>(path(id) + '/apply', 'POST'),
  artPrompt: (id: string, input: CreatorDraftArtPromptInput, signal?: AbortSignal) =>
    json<{ prompt: string; change_note?: string; fallback: boolean; dialect?: ImagePromptDialect; negative_prompt?: string }>(
      path(id) + '/art/prompt', 'POST', input, signal),
  generateArt: (id: string, input: CreatorDraftArtGenerateInput, signal?: AbortSignal) =>
    json<{ session: AiCreatorSession; asset_path: string; prompt: string; fallback: boolean }>(path(id) + '/art/generate', 'POST', input, signal),
  deleteArt: (id: string) => json<AiCreatorSession>(path(id) + '/art', 'DELETE'),
  abort: (id: string) => json<{ ok: true }>(path(id) + '/abort', 'POST'),
  stream: (id: string, input: AiCreatorTurnStreamInput, signal: AbortSignal,
    receive: (frame: EventFrame<AiCreatorSseEvents>) => void) =>
    consumeEvents<AiCreatorSseEvents>(path(id) + '/turn/stream', input, signal,
      ['start', 'reasoning', 'delta', 'draft_updating', 'draft', 'done', 'error'], receive,
      ({ event }) => event === 'done' || event === 'error'),
};
