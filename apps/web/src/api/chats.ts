import type { BatchDeleteResult, Chat, ChatDetail, ChatParticipant, ChatVaultConfig, GroupConfig, ChatMemory, ChatMemoryDetail, ChatTree, MemoryConfig, Message, MessageState, PacingConfig, PromptPreview, RegenerateHint, PolishDraftRequest, PolishDraftResponse, ReplySuggestionsResponse, StateValue, StreamRequest, VisualConfig } from '@tavern/shared';
import { chatDisplay } from './player-display';
import { apiPath, consumeStream, json, request, segment } from './client';

const path = (id: string) => '/chats/' + segment(id);
export type ChatPatch = Omit<Partial<Chat>, 'memory_config' | 'visual_config' | 'group_config' | 'vault_config' | 'pacing_config'> & {
  memory_config?: Partial<MemoryConfig>;
  visual_config?: Partial<VisualConfig>;
  group_config?: Partial<GroupConfig>;
  vault_config?: Partial<ChatVaultConfig>;
  pacing_config?: Partial<PacingConfig>;
};
export type ChatStreamInput = StreamRequest | {
  mode: 'regenerate';
  targetMessageId?: string;
  strategy?: 'auto' | 'swipe' | 'branch';
  hint?: RegenerateHint;
};
const memory = (id: string) => path(id) + '/memory';
const messages = (id: string) => path(id) + '/messages';
export const chatsApi = {
  importJsonl: (file: File, characterId: string) => {
    const form = new FormData();
    form.append('file', file);
    form.append('character_id', characterId);
    return json<ChatDetail>('/chats/import', 'POST', form);
  },
  export: (id: string, format: 'markdown' | 'txt' | 'json') => apiPath(path(id) + '/export?format=' + format),
  list: () => json<Chat[]>('/chats'),
  get: (id: string) => json<ChatDetail>(path(id)).then(chatDisplay),
  create: (input: Partial<Chat> & { participant_ids?: string[]; greetingIndex?: number }) => json<ChatDetail>('/chats', 'POST', input).then(chatDisplay),
  update: (id: string, input: ChatPatch) => json<ChatDetail>(path(id), 'PATCH', input).then(chatDisplay),
  addParticipant: (id: string, character_id: string) => json<ChatDetail>(path(id) + '/participants', 'POST', { character_id }),
  updateParticipant: (id: string, characterId: string, fields: Partial<Pick<ChatParticipant, 'sort_order' | 'talkativeness' | 'muted'>>) =>
    json<ChatDetail>(path(id) + '/participants/' + segment(characterId), 'PATCH', fields),
  removeParticipant: (id: string, characterId: string) => json<ChatDetail>(path(id) + '/participants/' + segment(characterId), 'DELETE'),
  batchDelete: (ids: string[]) => json<BatchDeleteResult>('/chats/batch-delete', 'POST', { ids }),
  remove: (id: string) => json(path(id), 'DELETE'),
  edit: (id: string, messageId: string, input: { content: string } | { greetingIndex: number }) =>
    json<Message>(messages(id) + '/' + segment(messageId), 'PATCH', input),
  removeMessage: (id: string, messageId: string, cascade = true) => json(messages(id) + '/' + segment(messageId) + '?cascade=' + cascade, 'DELETE'),
  tree: (id: string, signal?: AbortSignal) => json<ChatTree>(path(id) + '/tree', 'GET', undefined, signal),
  switchBranch: (id: string, targetMessageId: string) =>
    json<ChatDetail>(path(id) + '/branches/switch', 'POST', { targetMessageId }).then(chatDisplay),
  cloneBranch: (id: string, untilMessageId: string) =>
    json<ChatDetail>(path(id) + '/branches/clone', 'POST', { untilMessageId }).then(chatDisplay),
  swipe: (id: string, messageId: string, index: number) =>
    json<Message>(messages(id) + '/' + segment(messageId) + '/swipe', 'PATCH', { index }),
  setState: (id: string, messageId: string, swipe_index: number, state: Record<string, StateValue>) =>
    json<MessageState>(messages(id) + '/' + segment(messageId) + '/state', 'PUT', { swipe_index, state }),
  resetState: (id: string) => json<MessageState | null>(path(id) + '/state/reset', 'POST'),
  removeSwipe: (id: string, messageId: string, index: number) =>
    json<Message>(messages(id) + '/' + segment(messageId) + '/swipes/' + index, 'DELETE'),
  memory: (id: string, signal?: AbortSignal) => json<ChatMemoryDetail>(memory(id), 'GET', undefined, signal),
  setMemory: (id: string, summary: string) => json<{ memory: ChatMemory }>(memory(id), 'PUT', { summary }),
  clearMemory: (id: string) => json<{ ok: boolean }>(memory(id), 'DELETE'),
  compact: (id: string, input: { force?: boolean; fromScratch?: boolean }) =>
    json<{ memory: ChatMemory | null; uncompactedCount: number }>(memory(id) + '/compact', 'POST', input),
  rollbackMemory: (id: string) => json<{ memory: ChatMemory | null }>(memory(id) + '/rollback', 'POST'),
  abortMemory: (id: string) => json<{ ok: boolean; aborted: boolean }>(memory(id) + '/abort', 'POST'),
  preview: (id: string, draftUserMessage?: string, signal?: AbortSignal) =>
    json<PromptPreview>(path(id) + '/preview-prompt', 'POST', { draftUserMessage }, signal),
  async polishDraft(id: string, input: PolishDraftRequest, signal?: AbortSignal): Promise<PolishDraftResponse | undefined> {
    const response = await request(path(id) + '/polish-draft', 'POST', input, signal);
    return response.status === 204 ? undefined : response.json();
  },
  async suggestions(id: string, signal?: AbortSignal): Promise<ReplySuggestionsResponse> {
    const response = await request(path(id) + '/suggestions', 'POST', undefined, signal);
    return response.status === 204 ? { suggestions: [] } : response.json();
  },
  stream: (id: string, input: ChatStreamInput, signal: AbortSignal, receive: Parameters<typeof consumeStream>[3]) =>
    consumeStream(messages(id) + '/stream', input, signal, receive),
  abort: (id: string) => json<{ aborted: boolean }>(messages(id) + '/abort', 'POST'),
};
