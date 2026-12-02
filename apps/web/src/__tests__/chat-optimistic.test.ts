import type { ChatDetail, Message } from '@tavern/shared';
import { beforeEach, expect, test, vi } from 'vitest';
import type { consumeStream } from '../api/client';

const mocks = vi.hoisted(() => ({ stream: vi.fn(), get: vi.fn(), abort: vi.fn(),
  reportError: vi.fn(), info: vi.fn(), refresh: vi.fn(), refreshQuota: vi.fn() }));
vi.mock('../api/chats', () => ({ chatsApi: mocks }));
vi.mock('../lib/actions', () => ({ reportError: mocks.reportError }));
vi.mock('sonner', () => ({ toast: { info: mocks.info } }));
vi.mock('../stores/account.store', () => ({ useAccount: { getState: () => mocks } }));
vi.mock('../stores/catalog.store', () => ({ useCatalog: { getState: () => mocks } }));
vi.mock('../stores/ui.store', () => ({ useUI: { getState: () => ({ view: 'chats', recordId: 'chat' }) } }));

import { optimisticAssistantId, optimisticUserId, useChat } from '../stores/chat.store';

const assistant = {
  id: 'opening', chat_id: 'chat', role: 'assistant', parent_id: null, seq: 1,
  content: 'Welcome.', swipes: ['Welcome.'], active_swipe_index: 0, speaker_character_id: null, token_count: 0,
  metadata: {}, created_at: '', updated_at: '',
} satisfies Message;
const detail = { id: 'chat', messages: [assistant], active_leaf_message_id: assistant.id,
  memory: null, memory_config: { enabled: false }, illustrations: [] } as unknown as ChatDetail;
const read = () => useChat.getState();
const ids = () => read().detail?.messages.map(({ id }) => id);
const draft = 'I open the door.';
const input = { mode: 'send', content: draft } as const;

beforeEach(() => {
  vi.resetAllMocks();
  useChat.setState({ id: 'chat', detail, loading: false, drafts: { chat: draft }, generation: undefined });
});

test('shows both optimistic messages before the request and replaces them with real IDs on start', async () => {
  let receive!: Parameters<typeof consumeStream>[3];
  let finish!: () => void;
  mocks.stream.mockImplementation((_id, _input, _signal, callback) => {
    receive = callback;
    expect(ids()).toEqual(['opening', optimisticUserId, optimisticAssistantId]);
    expect(read().drafts.chat).toBe('');
    expect(read().generation).toMatchObject({ phase: 'preparing', assistantId: optimisticAssistantId });
    return new Promise<void>((resolve) => { finish = resolve; });
  });
  const sent = read().generate('chat', input);
  read().setDraft('chat', 'A second draft');
  receive({ event: 'start', data: { userMessageId: 'u1', assistantMessageId: 'a1' } });
  expect(ids()).toEqual(['opening', 'u1', 'a1']);
  expect(read().detail?.messages.at(-1)?.parent_id).toBe('u1');
  expect(read().generation).toMatchObject({ phase: 'preparing', assistantId: 'a1' });
  receive({ event: 'reasoning', data: { text: 'Consider the room.' } });
  expect(read().generation?.phase).toBe('thinking');
  receive({ event: 'delta', data: { text: 'The door creaks.' } });
  expect(read().generation?.phase).toBe('streaming');
  expect(read().detail?.messages.at(-1)).toMatchObject({ content: 'The door creaks.' });
  mocks.get.mockResolvedValue(read().detail);
  finish();
  await sent;
  expect(read().drafts.chat).toBe('A second draft');
  expect(read().generation).toBeUndefined();
});

test.each(['', 'New text'])('restores the failed draft only when the current draft is empty (%j)', async (newDraft) => {
  let reject!: (error: Error) => void;
  mocks.stream.mockImplementation(() => new Promise<void>((_, fail) => { reject = fail; }));
  const sent = read().generate('chat', { ...input, parentMessageId: null });
  expect(ids()).toEqual([optimisticUserId, optimisticAssistantId]);
  read().setDraft('chat', newDraft);
  const error = new Error('Provider unavailable');
  reject(error);
  await sent;
  expect(ids()).toEqual(['opening']);
  expect(read().detail?.active_leaf_message_id).toBe('opening');
  expect(read().drafts.chat).toBe(newDraft || draft);
  expect(mocks.reportError).toHaveBeenCalledWith(error);
});

test('stopping before start removes optimistic messages and returns the unsent text', async () => {
  mocks.abort.mockResolvedValue({ aborted: false });
  mocks.get.mockResolvedValue(detail);
  mocks.stream.mockImplementation((_id, _input, signal: AbortSignal) => new Promise<void>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const sent = read().generate('chat', input);
  await read().stop();
  await sent;
  expect(ids()).toEqual(['opening']);
  expect(read().drafts.chat).toBe(draft);
  expect(mocks.info).toHaveBeenCalledWith('已停止生成');
  expect(mocks.reportError).not.toHaveBeenCalled();
});
