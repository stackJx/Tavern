import type {
  AiCreatorSession, AiCreatorSessionDetail, AiCreatorSseEvents, Character, CreatorKind, CreatorJob, CreatorJobInput, ImagePromptDialect, LorebookWithEntries,
  CreatorDraftArtGenerateInput, CreatorDraftArtPromptInput, AiCreatorCreateSessionInput, AiCreatorTurnStreamInput, AiCreatorUpdateSessionInput,
} from '@tavern/shared';
import { consumeEvents, json, segment } from './client';
import type { EventFrame } from './client';

const sessions = '/ai-assist/sessions';
const path = (id: string) => sessions + '/' + segment(id);
const jobRequestSignal = (signal?: AbortSignal) => signal
  ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
export const aiCreatorApi = {
  list: (kind: CreatorKind) => json<AiCreatorSession[]>(sessions + '?kind=' + kind),
  create: (input: AiCreatorCreateSessionInput) => json<AiCreatorSession>(sessions, 'POST', input),
  get: (id: string, signal?: AbortSignal) => json<AiCreatorSessionDetail & { generation_active: boolean }>(path(id), 'GET', undefined, jobRequestSignal(signal)),
  submitJob: (id: string, input: CreatorJobInput) => json<CreatorJob>(path(id) + '/jobs', 'POST', input, jobRequestSignal()),
  latestJob: (id: string, signal?: AbortSignal) => json<CreatorJob | null>(path(id) + '/jobs/latest', 'GET', undefined, jobRequestSignal(signal)),
  getJob: (id: string, jobId: string, signal?: AbortSignal) => json<CreatorJob>(path(id) + '/jobs/' + segment(jobId), 'GET', undefined, jobRequestSignal(signal)),
  cancelJob: (id: string, jobId: string) => json<CreatorJob>(path(id) + '/jobs/' + segment(jobId) + '/cancel', 'POST', undefined, jobRequestSignal()),
  applyJob: (id: string, jobId: string, expected_revision: string) =>
    json<CreatorJob>(path(id) + '/jobs/' + segment(jobId) + '/apply', 'POST', { expected_revision }, jobRequestSignal()),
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
