// @vitest-environment happy-dom
import { characterInputSchema, chatInputSchema, messageSchema } from '@tavern/shared';
import type { ChatDetail, Message } from '@tavern/shared';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useDom } from './dom-fixture';

const mocks = vi.hoisted(() => ({ stream: vi.fn(), get: vi.fn(), abort: vi.fn(), markdownRenders: [] as string[] }));
vi.mock('../api/chats', () => ({ chatsApi: mocks }));
vi.mock('../components/chat/Markdown', () => ({
  default: ({ children }: { children: string }) => { mocks.markdownRenders.push(children); return <p>{children}</p>; },
}));

import { MessageBubble } from '../components/chat/MessageBubble';
import { useMedia } from '../lib/use-media';
import { useAccount } from '../stores/account.store';
import { useCatalog } from '../stores/catalog.store';
import { useChat } from '../stores/chat.store';

const dom = useDom();
const times = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

describe('useMedia', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('calls matchMedia once per unique query across many components and re-renders', async () => {
    const matchMedia = vi.fn((query: string) => ({
      matches: query.includes('min'), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    vi.stubGlobal('matchMedia', matchMedia);
    function Probe({ query }: { query: string }) {
      const [, setTick] = useState(0);
      const matches = useMedia(query);
      return <button onClick={() => setTick((n) => n + 1)}>{String(matches)}</button>;
    }
    await dom.render(<>
      {Array.from({ length: 6 }, (_, i) => <Probe key={i} query="(min-width: 4321px)" />)}
      {Array.from({ length: 4 }, (_, i) => <Probe key={'b' + i} query="(max-width: 1234px)" />)}
    </>);
    for (const button of Array.from(document.querySelectorAll('button'))) await act(() => button.click());
    await dom.render(<Probe query="(min-width: 4321px)" />);
    expect(matchMedia).toHaveBeenCalledTimes(2);
    expect(matchMedia.mock.calls.map(([query]) => query).sort()).toEqual(['(max-width: 1234px)', '(min-width: 4321px)']);
  });
});

describe('chat.store streaming batching', () => {
  const assistant = messageSchema.parse({
    id: 'opening', chat_id: 'chat', role: 'assistant', parent_id: null, seq: 1, content: 'Welcome.', swipes: ['Welcome.'],
    active_swipe_index: 0, token_count: 0, metadata: {}, ...times,
  });
  const detail = { id: 'chat', messages: [assistant], active_leaf_message_id: assistant.id,
    memory: null, memory_config: { enabled: false }, illustrations: [] } as unknown as ChatDetail;
  const original = useChat.getState();
  let frames: FrameRequestCallback[] = [];

  beforeEach(() => {
    frames = [];
    vi.resetAllMocks();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames[id - 1] = () => {}; });
    useCatalog.setState({ refresh: vi.fn() });
    useAccount.setState({ refreshQuota: vi.fn() });
    useChat.setState({ id: 'chat', detail, loading: false, drafts: {}, generation: undefined });
  });
  afterEach(() => { vi.unstubAllGlobals(); useChat.setState(original); useAccount.setState({ account: undefined }); });

  test('applies the first delta synchronously, then coalesces the rest of the frame into one update', async () => {
    let receive!: (frame: unknown) => void;
    let finish!: () => void;
    mocks.stream.mockImplementation((_id, _input, _signal, callback) => {
      receive = callback;
      return new Promise<void>((resolve) => { finish = resolve; });
    });
    const sent = useChat.getState().generate('chat', { mode: 'send', content: 'hi' });
    const last = () => useChat.getState().detail!.messages.at(-1)!;
    receive({ event: 'start', data: { userMessageId: 'u1', assistantMessageId: 'a1' } });
    receive({ event: 'delta', data: { text: 'A' } });
    expect(last().content).toBe('A');
    expect(useChat.getState().generation?.phase).toBe('streaming');
    expect(frames).toHaveLength(1);

    let updates = 0;
    const unsubscribe = useChat.subscribe(() => { updates++; });
    for (const text of ['B', 'C', 'D', 'E', 'F']) receive({ event: 'delta', data: { text } });
    expect(updates).toBe(0);
    expect(last().content).toBe('A');
    await act(async () => frames.shift()!(0));
    expect(updates).toBe(1);
    expect(last().content).toBe('ABCDEF');
    unsubscribe();

    receive({ event: 'delta', data: { text: 'G' } });
    const done: Message = { ...last(), id: 'a1', content: 'ABCDEFG', swipes: ['ABCDEFG'] };
    receive({ event: 'done', data: { message: done } });
    expect(last().content).toBe('ABCDEFG');
    mocks.get.mockResolvedValue(useChat.getState().detail);
    finish();
    await sent;
    expect(useChat.getState().generation).toBeUndefined();
    expect(last().content).toBe('ABCDEFG');
    await act(async () => { for (const frame of frames.splice(0)) frame(0); });
    expect(last().content).toBe('ABCDEFG');
  });
});

describe('MessageBubble memoization', () => {
  const character = { ...characterInputSchema.parse({ name: '邵迟' }), id: 'card', ...times };
  const make = (id: string, seq: number, content: string): Message => messageSchema.parse({
    id, chat_id: 'room', role: 'assistant', parent_id: null, seq, content, swipes: [content],
    active_swipe_index: 0, token_count: 1, metadata: {}, ...times,
  });
  const base = chatInputSchema.parse({ title: '钟楼', character_id: 'card' });
  const illustrations: ChatDetail['illustrations'] = [];
  const chatWith = (messages: Message[]) => ({
    ...base, id: 'room', character, model: null, provider: null,
    active_leaf_message_id: messages.at(-1)!.id, state: null, preset: null, persona: null, memory: null, has_branches: false,
    lorebooks: [], messages, illustrations, regex_scripts: [], ...times,
  }) as unknown as ChatDetail;
  const noop = () => {};
  const remove = async () => {};

  test('re-rendering with a changed second message leaves the first bubble untouched', async () => {
    mocks.markdownRenders.length = 0;
    const first = make('m1', 1, 'first-text');
    const second = make('m2', 2, 'second-v1');
    const view = (chat: ChatDetail) => <>{chat.messages.map((message, index) => <MessageBubble key={message.id} chat={chat}
      message={message} latestAssistant={index === chat.messages.length - 1} onConfirm={noop} remove={remove}
      isLatest={index === chat.messages.length - 1} isOnlyMessage={chat.messages.length === 1} />)}</>;
    await dom.render(view(chatWith([first, second])));
    await vi.waitFor(() => expect(mocks.markdownRenders).toContain('second-v1'));
    const firstRenders = () => mocks.markdownRenders.filter((text) => text === 'first-text').length;
    expect(firstRenders()).toBe(1);
    await dom.render(view(chatWith([first, { ...second, content: 'second-v2', swipes: ['second-v2'] }])));
    expect(mocks.markdownRenders).toContain('second-v2');
    expect(firstRenders()).toBe(1);
  });
});
