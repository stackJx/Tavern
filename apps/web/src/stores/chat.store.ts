import type { ChatDetail, MemoryHint, Message, VisualConfig } from '@tavern/shared';
import { create } from 'zustand';
import { toast } from 'sonner';
import { chatsApi } from '../api/chats';
import type { ChatPatch, ChatStreamInput } from '../api/chats';
import { ApiError } from '../api/client';
import { reportError } from '../lib/actions';
import { useAccount } from './account.store';
import { useUI } from './ui.store';
import { useCatalog } from './catalog.store';

export const optimisticUserId = '__optimistic_user__';
export const optimisticAssistantId = '__optimistic_assistant__';
export interface Generation {
  id: string;
  controller: AbortController;
  assistantId?: string;
  phase: 'preparing' | 'thinking' | 'streaming';
}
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
  visualPreviews: Record<string, Partial<VisualConfig>>;
  previewVisual: (id: string, fields: Partial<VisualConfig>, debounce?: boolean) => void;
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

function sendHistory(messages: Message[], parentId?: string | null) {
  if (parentId === undefined) return messages;
  return messages.slice(0, messages.findIndex(({ id }) => id === parentId) + 1);
}

let loadSequence = 0;
type VisualSave = {
  delayed: Partial<VisualConfig>;
  ready: Partial<VisualConfig>;
  timer?: ReturnType<typeof setTimeout>;
  inFlight?: Promise<void>;
};
const visualSaves = new Map<string, VisualSave>();

function persistVisual(id: string, queue?: VisualSave) {
  const state = useChat.getState();
  if (!queue || queue.inFlight || state.generation?.id === id || !Object.keys(queue.ready).length) return;
  const fields = queue.ready;
  queue.ready = {};
  queue.inFlight = state.patch(id, { visual_config: fields }).catch(reportError).finally(() => {
    if (visualSaves.get(id) !== queue) return;
    useChat.setState(({ visualPreviews }) => {
      const { [id]: preview, ...rest } = visualPreviews;
      const latest = { ...preview };
      for (const key of Object.keys(fields) as (keyof VisualConfig)[]) {
        if (!Object.hasOwn(queue.ready, key) && !Object.hasOwn(queue.delayed, key) && latest[key] === fields[key]) delete latest[key];
      }
      if (Object.keys(latest).length) rest[id] = latest;
      return { visualPreviews: rest };
    });
    queue.inFlight = undefined;
    if (!queue.timer && !Object.keys(queue.ready).length) visualSaves.delete(id);
    else persistVisual(id, queue);
  });
}

function forgetChats(ids: string[], clearDrafts = true) {
  if (!ids.length) return;
  const removed = new Set(ids);
  for (const id of ids) {
    clearTimeout(visualSaves.get(id)?.timer);
    visualSaves.delete(id);
  }
  useChat.setState(({ visualPreviews }) => ({ visualPreviews: Object.fromEntries(Object.entries(visualPreviews).filter(([id]) => !removed.has(id))) }));
  if (clearDrafts) useChat.setState(({ drafts }) => ({ drafts: Object.fromEntries(Object.entries(drafts).filter(([id]) => !removed.has(id))) }));
  const catalog = useCatalog.getState();
  const chats = catalog.chats?.filter(({ id }) => !removed.has(id));
  useCatalog.setState({ chats });
  void catalog.refresh('chats');
  const current = useUI.getState();
  if (current.view === 'chats' && removed.has(current.recordId)) current.navigate('chats', chats?.[0]?.id, true);
}

export const useChat = create<ChatState>((set, get) => ({
  id: '', loading: false, drafts: {}, visualPreviews: {}, compacting: new Set(),
  setDraft: (id, content) => set(({ drafts }) => ({ drafts: { ...drafts, [id]: content } })),
  async load(id) {
    if (id && get().detail?.id === id && get().generation?.id === id) return;
    const count = ++loadSequence;
    set((state) => ({ id, loading: Boolean(id && state.detail?.id !== id), detail: state.detail?.id === id ? state.detail : undefined }));
    if (!id) return;
    try {
      const detail = await chatsApi.get(id);
      if (count === loadSequence && (get().generation?.id !== id || !get().detail)) set({ detail, loading: false });
    } catch (error) {
      if (count === loadSequence && (get().generation?.id !== id || !get().detail)) {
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
    const current = get();
    if (current.id === id && current.detail?.id === id && patch.visual_config && Object.keys(patch).length === 1) {
      const fields = Object.fromEntries(Object.keys(patch.visual_config).map((key) =>
        [key, detail.visual_config[key as keyof VisualConfig]]));
      loadSequence++;
      set({ detail: { ...current.detail, visual_config: { ...current.detail.visual_config, ...fields },
        updated_at: current.detail.updated_at > detail.updated_at ? current.detail.updated_at : detail.updated_at } });
    } else if (current.id === id && current.generation?.id !== id) set({ detail });
    void useCatalog.getState().refresh('chats');
  },
  previewVisual(id, fields, debounce = false) {
    const { detail, visualPreviews } = get();
    if (detail?.id !== id) return;
    const visual = { ...detail.visual_config, ...visualPreviews[id] };
    const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== visual[key as keyof VisualConfig]));
    if (!Object.keys(changed).length) return;
    set({ visualPreviews: { ...visualPreviews, [id]: { ...visualPreviews[id], ...changed } } });
    const queue = visualSaves.get(id) ?? { ready: {}, delayed: {} };
    visualSaves.set(id, queue);
    if (!debounce) {
      for (const key of Object.keys(changed) as (keyof VisualConfig)[]) delete queue.delayed[key];
      Object.assign(queue.ready, changed);
      persistVisual(id, queue);
      return;
    }
    for (const key of Object.keys(changed) as (keyof VisualConfig)[]) delete queue.ready[key];
    Object.assign(queue.delayed, changed);
    clearTimeout(queue.timer);
    queue.timer = setTimeout(() => {
      queue.timer = undefined;
      Object.assign(queue.ready, queue.delayed);
      queue.delayed = {};
      persistVisual(id, queue);
    }, 300);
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
    const rollbackDraft = input.mode === 'send' ? input.content : undefined;
    const phase = 'preparing';
    loadSequence++;
    if (input.mode === 'send') {
      const history = sendHistory(initial.messages, input.parentMessageId);
      const user = runningMessage(optimisticUserId, 'user', { ...initial, messages: history }, input.content);
      const assistant = runningMessage(optimisticAssistantId, 'assistant', { ...initial, messages: [...history, user] });
      set(({ drafts }) => ({
        generation: { id, controller, assistantId: assistant.id, phase },
        detail: { ...initial, messages: [...history, user, assistant], active_leaf_message_id: assistant.id },
        drafts: input.parentMessageId !== undefined && drafts[id] && drafts[id] !== input.content
          ? drafts : { ...drafts, [id]: '' },
      }));
    } else set({ generation: { id, controller, phase } });
    let started = false;
    let assistantId: string | undefined;
    let hint: MemoryHint | undefined;
    let pendingDelta = '';
    let pendingReasoning = '';
    let rafId: number | null = null;
    let coolingDown = false;
    const hasRaf = typeof requestAnimationFrame === 'function';
    const applyBuffered = () => {
      if (!pendingDelta && !pendingReasoning) return;
      const delta = pendingDelta;
      const reasoning = pendingReasoning;
      pendingDelta = '';
      pendingReasoning = '';
      set(({ detail, generation }) => {
        let next = generation;
        if (generation && delta) next = generation.phase === 'streaming' ? generation : { ...generation, phase: 'streaming' };
        else if (generation?.phase === 'preparing' && reasoning) next = { ...generation, phase: 'thinking' };
        if (!detail || detail.id !== id) return { generation: next };
        const messages = detail.messages.map((message) => {
          if (message.id !== assistantId) return message;
          return {
            ...message,
            ...(delta ? { content: message.content + delta } : {}),
            ...(reasoning ? { metadata: { ...message.metadata, reasoning: String(message.metadata.reasoning ?? '') + reasoning } } : {}),
          };
        });
        return { generation: next, detail: { ...detail, messages } };
      });
    };
    const cancelFlush = () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
      coolingDown = false;
    };
    const flushNow = () => { cancelFlush(); applyBuffered(); };
    try {
      const savingVisual = visualSaves.get(id)?.inFlight;
      if (savingVisual) {
        await savingVisual;
        controller.signal.throwIfAborted();
      }
      await chatsApi.stream(id, input, controller.signal, (frame) => {
        if (frame.event === 'error') { flushNow(); throw new ApiError(frame.data.message, frame.data.code); }
        if (frame.event === 'delta' || frame.event === 'reasoning') {
          if (frame.event === 'delta') pendingDelta += frame.data.text;
          else pendingReasoning += frame.data.text;
          const phase = get().generation?.phase;
          const transition = frame.event === 'reasoning' ? phase === 'preparing' : phase !== 'streaming';
          if (transition || !coolingDown || !hasRaf) {
            applyBuffered();
            if (hasRaf && rafId === null) {
              coolingDown = true;
              rafId = requestAnimationFrame(() => {
                rafId = null;
                coolingDown = false;
                applyBuffered();
              });
            }
          }
          return;
        }
        flushNow();
        const first = !started;
        if (frame.event === 'start') {
          started = true;
          assistantId = frame.data.assistantMessageId;
          if (frame.data.strategy === 'branch') toast.info('已开启新分支，可随时切回原剧情');
        }
        if (frame.event === 'done') hint = frame.data.memoryHint;
        set(({ detail, generation }) => {
          let next = generation;
          if (frame.event === 'start') next = { id, controller, assistantId, phase: 'preparing' };
          if (!detail || detail.id !== id) return { generation: next };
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
            if (first && (input.mode === 'send' || input.mode === 'scene_cue')) {
              const optimistic = messages.find(({ id }) => id === optimisticUserId);
              messages = sendHistory(messages.filter(({ id }) => id !== optimisticUserId && id !== optimisticAssistantId), input.parentMessageId);
              const cue = frame.data.cueMessage;
              if (cue && !messages.some(message => message.id === cue.id)) {
                const next = messages.findIndex(message => message.id === frame.data.userMessageId || message.id === assistantId);
                const at = next < 0 ? messages.length : next;
                messages = [...messages.slice(0, at), cue, ...messages.slice(at)];
              }
              const userId = frame.data.userMessageId;
              if (input.mode === 'send' && userId && !messages.some(({ id }) => id === userId)) {
                messages = [...messages, optimistic ? { ...optimistic, id: userId, parent_id: messages.at(-1)?.id ?? null, seq: (messages.at(-1)?.seq ?? 0) + 1 }
                  : runningMessage(userId, 'user', { ...detail, messages }, input.content)];
              }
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
          }
          const memory = detail.memory?.covered_until_message_id && !messages.some(({ id }) => id === detail.memory?.covered_until_message_id)
            ? null : detail.memory;
          const state = frame.event === 'start' && frame.data.state !== undefined ? frame.data.state
            : frame.event === 'done' && frame.data.state ? frame.data.state : detail.state;
          const character = frame.event === 'start' && frame.data.speakerCharacterId
            ? detail.speakers?.[frame.data.speakerCharacterId] ?? detail.character : detail.character;
          return { generation: next, detail: { ...detail, character, messages, memory, state, active_leaf_message_id: messages.at(-1)?.id ?? null } };
        });
      });
    } catch (error) {
      if (controller.signal.aborted) toast.info('已停止生成');
      else reportError(error);
    } finally {
      flushNow();
      if (!started && rollbackDraft !== undefined) {
        set(({ detail, drafts }) => ({
          detail: detail?.id === id && detail.messages.some((message) => message.id === optimisticUserId)
            ? { ...detail, messages: initial.messages, active_leaf_message_id: initial.active_leaf_message_id } : detail,
          drafts: drafts[id] ? drafts : { ...drafts, [id]: rollbackDraft },
        }));
      }
      if (started || controller.signal.aborted) {
        for (let attempt = 0; attempt < 8 && get().id === id; attempt++) {
          try {
            const existingArt = get().detail?.illustrations;
            const detail = await chatsApi.get(id);
            if (get().id !== id) break;
            const saved = detail.messages.find((message) => message.id === assistantId);
            if (controller.signal.aborted && started && saved && !saved.metadata.status && attempt < 7) {
              await new Promise((resolve) => setTimeout(resolve, 75));
              continue;
            }
            const addedArt = get().detail?.illustrations?.filter((item) =>
              !existingArt?.some(({ id }) => id === item.id) && !detail.illustrations?.some(({ id }) => id === item.id));
            loadSequence++;
            set({ detail: addedArt?.length ? { ...detail, illustrations: [...detail.illustrations, ...addedArt] } : detail, loading: false });
            break;
          } catch { break; }
        }
      }
      if (get().generation?.controller === controller) set({ generation: undefined });
      persistVisual(id, visualSaves.get(id));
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
