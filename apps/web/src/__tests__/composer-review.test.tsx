// @vitest-environment happy-dom
import type { ChatDetail } from '@tavern/shared';
import { act } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { useDom } from './dom-fixture';

const mocks = vi.hoisted(() => ({ suggestions: vi.fn(), generate: vi.fn() }));
vi.mock('../api/chats', () => ({ chatsApi: { suggestions: mocks.suggestions } }));

import { Composer } from '../components/chat/Composer';
import { useChat } from '../stores/chat.store';

const dom = useDom();
const chat = { id: 'chat', model: 'story', provider: {}, messages: [] } as unknown as ChatDetail;
beforeEach(() => {
  vi.resetAllMocks();
  useChat.setState({ drafts: { chat: '我推开门。' }, generate: mocks.generate });
});

test('can send while a suggestion is pending, aborting it and ignoring a late result', async () => {
  const work = Promise.withResolvers<unknown>();
  mocks.suggestions.mockReturnValue(work.promise);
  await dom.render(<Composer chat={chat} />);
  await act(() => dom.button('灵感').click());
  const signal = mocks.suggestions.mock.calls[0][1] as AbortSignal;
  expect(dom.button('发送').disabled).toBe(false);
  await act(() => dom.button('发送').click());
  expect(signal.aborted).toBe(true);
  expect(mocks.generate).toHaveBeenCalledWith('chat', { mode: 'send', content: '我推开门。' });
  await act(() => work.resolve({ suggestions: ['过期的建议'] }));
  expect(document.querySelector('.composer-suggestions')).toBeNull();
});

test('dismisses suggestions without editing the draft', async () => {
  mocks.suggestions.mockResolvedValue({ suggestions: ['我停下来。'] });
  await dom.render(<Composer chat={chat} />);
  await act(() => dom.button('灵感').click());
  expect(dom.button('我停下来。')).toBeDefined();
  await act(() => dom.button('收起回复灵感').click());
  expect(document.querySelector('.composer-suggestions')).toBeNull();
  expect(useChat.getState().drafts.chat).toBe('我推开门。');
});
