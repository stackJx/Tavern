import type { ChatDetail, MemoryHint, Message } from '@tavern/shared';
import { create } from 'zustand';
import { toast } from 'sonner';
import { chatsApi } from '../api/chats';
import type { ChatPatch, ChatStreamInput } from '../api/chats';
import { ApiError } from '../api/client';
import { reportError } from '../lib/actions';
import { useAccount } from './account.store';
import { useUI } from './ui.store';
import { useCatalog } from './catalog.store';

interface Generation { id: string; controller: AbortController; assistantId?: string; }
interface ChatState {
  id: string;
  detail?: ChatDetail;
  loading: boolean;
  drafts: Record<string, string>;
  generation?: Generation;
  compacting: ReadonlySet<string>;
  syncMemory: (id: string) => Promise<void>;
  compact: (id: string, input?: { force?: boolean; fromScratch?: boolean }) => Promise<void>;
  switchBranch: (id: string, target: string) => Promise<void>;
  swipe: (id: string, messageId: string, index: number, remove?: boolean) => Promise<void>;
  setDraft: (id: string, content: string) => void;
  load: (id: string) => Promise<void>;
  batchRemove: (ids: string[]) => ReturnType<typeof chatsApi.batchDelete>;
  remove: (id: string) => Promise<void>;
  setDetail: (chat: ChatDetail) => void;
  patch: (id: string, patch: ChatPatch) => Promise<void>;
  edit: (id: string, message: string, patch: { content: string } | { greetingIndex: number }) => Promise<void>;
  generate: (id: string, input: ChatStreamInput) => Promise<void>;
  stop: () => Promise<void>;
}

function runningMessage(id: string, role: Message['role'], detail: ChatDetail, content = ''): Message {
  const created = new Date().toISOString();
  const previous = detail.messages.at(-1);
  return {
    id, chat_id: detail.id, parent_id: previous?.id ?? null, seq: (previous?.seq ?? 0) + 1, role, content, speaker_character_id: null,
    swipes: [content], active_swipe_index: 0, token_count: 0, metadata: {}, created_at: created, updated_at: created,
  };
}

let loadSequence = 0;
function forgetChats(ids: string[], clearDrafts = true) {
  if (!ids.length) return;
  const removed = new Set(ids);
  if (clearDrafts) useChat.setState(({ drafts }) => ({ drafts: Object.fromEntries(Object.entries(drafts).filter(([id]) => !removed.has(id))) }));
  const catalog = useCatalog.getState();
  const chats = catalog.chats?.filter(({ id }) => !removed.has(id));
  useCatalog.setState({ chats });
  void catalog.refresh('chats');
  const current = useUI.getState();
  if (current.view === 'chats' && removed.has(current.recordId)) current.navigate('chats', chats?.[0]?.id, true);
}

export const useChat = create<ChatState>((set, get) => ({
  id: '', loading: false, drafts: {}, compacting: new Set(),
  setDraft: (id, content) => set(({ drafts }) => ({ drafts: { ...drafts, [id]: content } })),
  async load(id) {
    if (id && get().detail?.id === id && get().generation?.id === id) return;
    const count = ++loadSequence;
    set((state) => ({ id, loading: Boolean(id && state.detail?.id !== id), detail: state.detail?.id === id ? state.detail : undefined }));
    if (!id) return;
    try {
      const detail = await chatsApi.get(id);
      if (count === loadSequence) set({ detail, loading: false });
    } catch (error) {
      if (count === loadSequence) {
        if (error instanceof ApiError && error.code === 'NOT_FOUND' && error.status === 404 && error.message === 'Chat not found') {
          set({ id: '', detail: undefined, loading: false });
          // Only recover a missing Chat, not e.g. its missing Character dependency.
          // A stale bookmark, another tab's deletion, or a changed account scope.
          // Preserve unsent text: a 404 does not prove the data was deleted.
          forgetChats([id], false);
          toast.info('会话不存在或当前不可访问，已刷新会话列表');
        } else {
          set({ detail: undefined, loading: false });
          reportError(error);
        }
      }
    }
  },
  async remove(id) {
    await chatsApi.remove(id);
    forgetChats([id]);
  },
  async batchRemove(ids) {
    const result = await chatsApi.batchDelete(ids);
    forgetChats(result.deleted_ids);
    return result;
  },
  setDetail(detail) {
    loadSequence++;
    set({ id: detail.id, detail, loading: false });
  },
  async patch(id, patch) {
    const detail = await chatsApi.update(id, patch);
    if (get().id === id) set({ detail });
    void useCatalog.getState().refresh('chats');
  },
  async syncMemory(id) {
    const current = get().detail;
    if (current?.id !== id) return;
    const leaf = current.active_leaf_message_id;
    const { memory } = await chatsApi.memory(id);
    set(({ detail }) => detail?.id === id && detail.active_leaf_message_id === leaf
      ? { detail: { ...detail, memory } } : {});
  },
  async compact(id, input = {}) {
    if (get().compacting.has(id)) return;
    set(({ compacting }) => ({ compacting: new Set([...compacting, id]) }));
    try {
      await chatsApi.compact(id, input);
      await get().syncMemory(id);
    } finally {
      set(({ compacting }) => ({ compacting: new Set([...compacting].filter((key) => key !== id)) }));
    }
  },
  async switchBranch(id, target) {
    const detail = await chatsApi.switchBranch(id, target);
    if (get().id === id) set({ detail });
    void useCatalog.getState().refresh('chats');
  },
  async swipe(id, messageId, index, remove = false) {
    if (remove) await chatsApi.removeSwipe(id, messageId, index);
    else await chatsApi.swipe(id, messageId, index);
    if (get().id === id) await get().load(id);
  },
  async edit(id, messageId, patch) {
    await chatsApi.edit(id, messageId, patch);
    if (get().id === id) await get().load(id);
    void useCatalog.getState().refresh('chats');
  },
  async generate(id, input) {
    if (get().generation) { toast.info('已有一条回复正在生成'); return; }
    const initial = get().detail;
    if (!initial || initial.id !== id) return;
    const controller = new AbortController();
    set({ generation: { id, controller } });
    let started = false;
    let assistantId: string | undefined;
    let hint: MemoryHint | undefined;
    try {
      await chatsApi.stream(id, input, controller.signal, (frame) => {
        if (frame.event === 'error') throw new ApiError(frame.data.message, frame.data.code);
        const first = !started;
        if (frame.event === 'start') {
          started = true;
          assistantId = frame.data.assistantMessageId;
          if (first && input.mode === 'send' && get().drafts[id] === input.content) get().setDraft(id, '');
          set({ generation: { id, controller, assistantId } });
          if (frame.data.strategy === 'branch') toast.info('已开启新分支，可随时切回原剧情');
        }
        if (frame.event === 'done') hint = frame.data.memoryHint;
        set(({ detail }) => {
          if (!detail || detail.id !== id) return {};
          let messages = detail.messages;
          if (frame.event === 'start') {
            if (frame.data.strategy === 'swipe') {
              messages = messages.map((message) => message.id === assistantId
                ? { ...message, content: '', metadata: {} } : message);
            } else if (first && input.mode === 'regenerate') {
              const index = input.targetMessageId
                ? messages.findIndex((message) => message.id === input.targetMessageId)
                : messages.findLastIndex((message) => message.role === 'assistant');
              if (index !== -1) messages = messages.slice(0, index);
            }
            if (first && input.mode === 'send' && input.parentMessageId !== undefined) {
              const index = messages.findIndex(({ id }) => id === input.parentMessageId);
              messages = messages.slice(0, index + 1);
            }
            if (input.mode === 'send' && frame.data.userMessageId && !messages.some((message) => message.id === frame.data.userMessageId)) {
              messages = [...messages, runningMessage(frame.data.userMessageId, 'user', { ...detail, messages }, input.content)];
            }
            if (!messages.some((message) => message.id === assistantId)) {
              messages = [...messages, {
                ...runningMessage(frame.data.assistantMessageId, 'assistant', { ...detail, messages }),
                speaker_character_id: frame.data.speakerCharacterId ?? null,
              }];
            }
          } else if (frame.event === 'done') {
            messages = messages.map((message) => message.id === frame.data.message.id
              ? { ...frame.data.message, branch: message.branch } : message);
          } else {
            messages = messages.map((message) => {
              if (message.id !== assistantId) return message;
              if (frame.event === 'delta') return { ...message, content: message.content + frame.data.text };
              return { ...message, metadata: { ...message.metadata, reasoning: String(message.metadata.reasoning ?? '') + frame.data.text } };
            });
          }
          const memory = detail.memory?.covered_until_message_id && !messages.some(({ id }) => id === detail.memory?.covered_until_message_id)
            ? null : detail.memory;
          const state = frame.event === 'start' && frame.data.state !== undefined ? frame.data.state
            : frame.event === 'done' && frame.data.state ? frame.data.state : detail.state;
          const character = frame.event === 'start' && frame.data.speakerCharacterId
            ? detail.speakers?.[frame.data.speakerCharacterId] ?? detail.character : detail.character;
          return { detail: { ...detail, character, messages, memory, state, active_leaf_message_id: messages.at(-1)?.id ?? null } };
        });
      });
    } catch (error) {
      if (controller.signal.aborted) toast.info('已停止生成');
      else reportError(error);
    } finally {
      if (started || controller.signal.aborted) {
        for (let attempt = 0; attempt < 8 && get().id === id; attempt++) {
          try {
            const detail = await chatsApi.get(id);
            if (get().id !== id) break;
            const saved = detail.messages.find((message) => message.id === assistantId);
            if (controller.signal.aborted && started && saved && !saved.metadata.status && attempt < 7) {
              await new Promise((resolve) => setTimeout(resolve, 75));
              continue;
            }
            set({ detail });
            break;
          } catch { break; }
        }
      }
      if (get().generation?.controller === controller) set({ generation: undefined });
      const current = get().detail;
      const config = current?.id === id ? current.memory_config : initial.memory_config;
      if (hint?.needsCompact && config.enabled && config.mode === 'auto'
        && (current?.id !== id || current.active_leaf_message_id === assistantId)) {
        void get().compact(id).catch(() => {});
      }
      void useCatalog.getState().refresh('chats');
      useAccount.getState().refreshQuota();
    }
  },
  async stop() {
    const generation = get().generation;
    if (!generation) return;
    const requested = chatsApi.abort(generation.id);
    generation.controller.abort();
    await requested.catch(() => undefined);
  },
}));
