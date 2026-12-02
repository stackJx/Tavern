import { visualConfigSchema } from '@tavern/shared';
import type { ChatDetail, VisualConfig } from '@tavern/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ update: vi.fn(), refresh: vi.fn(), reportError: vi.fn(), stream: vi.fn() }));
vi.mock('../api/chats', () => ({ chatsApi: mocks }));
vi.mock('../lib/actions', () => ({ reportError: mocks.reportError }));
vi.mock('../stores/catalog.store', () => ({ useCatalog: { getState: () => mocks } }));
vi.mock('../stores/ui.store', () => ({ useUI: { getState: () => ({}) } }));

import { useChat } from '../stores/chat.store';

const state = () => useChat.getState();
const chat = { id: 'chat', updated_at: '', visual_config: visualConfigSchema.parse({}), messages: [], memory_config: { enabled: false } } as unknown as ChatDetail;
let saved: VisualConfig;
function response(fields: Partial<VisualConfig>) {
  saved = { ...saved, ...fields };
  return { ...chat, visual_config: saved };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  saved = chat.visual_config;
  useChat.setState({ id: chat.id, detail: chat, visualPreviews: {}, generation: undefined });
  mocks.update.mockImplementation(async (_id, { visual_config }) => response(visual_config));
});
afterEach(() => vi.useRealTimers());

test('previews immediately, saves selections immediately, and debounces the latest slider values', async () => {
  state().previewVisual('chat', { background_blur: 9 }, true);
  await vi.advanceTimersByTimeAsync(200);
  state().previewVisual('chat', { background_blur: 18, background_dim: 0.5 }, true);
  expect(state().visualPreviews.chat).toEqual({ background_blur: 18, background_dim: 0.5 });
  expect(mocks.update).not.toHaveBeenCalled();
  state().previewVisual('chat', { portrait_frame: 'card' });
  expect(mocks.update).toHaveBeenCalledWith('chat', { visual_config: { portrait_frame: 'card' } });
  await vi.advanceTimersByTimeAsync(299);
  expect(mocks.update).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(mocks.update).toHaveBeenLastCalledWith('chat', { visual_config: { background_blur: 18, background_dim: 0.5 } });
  expect(state().visualPreviews.chat).toBeUndefined();
  expect(state().detail?.visual_config).toMatchObject({ portrait_frame: 'card', background_blur: 18, background_dim: 0.5 });
});

test('serializes writes and keeps the newer selection visible while the first save is pending', async () => {
  const first = Promise.withResolvers<ChatDetail>();
  mocks.update.mockReturnValueOnce(first.promise);
  state().previewVisual('chat', { portrait_frame: 'card' });
  state().previewVisual('chat', { portrait_frame: 'none' });
  expect(mocks.update).toHaveBeenCalledTimes(1);
  expect(state().visualPreviews.chat).toEqual({ portrait_frame: 'none' });
  first.resolve(response({ portrait_frame: 'card' }));
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.update).toHaveBeenCalledTimes(2);
  expect(state().visualPreviews.chat).toBeUndefined();
  expect(state().detail?.visual_config.portrait_frame).toBe('none');
});

test('holds debounced updates during generation and saves them when it finishes', async () => {
  const reply = Promise.withResolvers<void>();
  mocks.stream.mockReturnValue(reply.promise);
  state().previewVisual('chat', { background_blur: 19 }, true);
  const sending = state().generate('chat', { mode: 'send', content: '继续剧情' });
  await vi.advanceTimersByTimeAsync(300);
  expect(state().visualPreviews.chat?.background_blur).toBe(19);
  expect(mocks.update).not.toHaveBeenCalled();
  reply.resolve();
  await sending;
  await vi.advanceTimersByTimeAsync(0);
  expect(state().detail?.visual_config.background_blur).toBe(19);
});

test('keeps the user message optimistic while waiting for an in-flight appearance save', async () => {
  const saving = Promise.withResolvers<ChatDetail>();
  mocks.update.mockReturnValueOnce(saving.promise);
  state().previewVisual('chat', { portrait_frame: 'none' });
  const sending = state().generate('chat', { mode: 'send', content: '继续剧情' });
  expect(state().detail?.messages[0].content).toBe('继续剧情');
  expect(mocks.stream).not.toHaveBeenCalled();
  saving.resolve(response({ portrait_frame: 'none' }));
  await sending;
  expect(mocks.stream).toHaveBeenCalledTimes(1);
  expect(state().detail?.visual_config.portrait_frame).toBe('none');
});
