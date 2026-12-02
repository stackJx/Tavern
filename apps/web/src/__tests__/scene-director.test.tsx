// @vitest-environment happy-dom
import { characterInputSchema, chatInputSchema, publicProviderSchema, messageSchema, type ChatDetail } from '@tavern/shared';
import { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { Composer } from '../components/chat/Composer';
import { MessageBubble } from '../components/chat/MessageBubble';
import VisualNovelStage from '../components/chat/VisualNovelStage';
import { useAccount } from '../stores/account.store';
import { useChat } from '../stores/chat.store';
import { chatsApi } from '../api/chats';
import { useDom } from './dom-fixture';

const dom = useDom();
const times = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const character = { ...characterInputSchema.parse({ name: '旅人' }), id: 'card', ...times };
const sceneCue = { type: 'time_skip', presetId: 'time_next_morning' } as const;
const marker = messageSchema.parse({
  id: 'cue',
  chat_id: 'room',
  role: 'system',
  parent_id: null,
  seq: 1,
  content: '【切时间】次日清晨',
  swipes: ['【切时间】次日清晨'],
  active_swipe_index: 0,
  token_count: 0,
  metadata: { sceneCue: { ...sceneCue, label: '切时间', summary: '次日清晨' } },
  ...times,
});
const chat = {
  ...chatInputSchema.parse({ title: '故事', character_id: 'card' }),
  id: 'room',
  character,
  model: 'story',
  provider: publicProviderSchema.parse({
    id: 'provider',
    type: 'openai_compatible',
    name: 'Demo',
    base_url: 'https://model.test',
    default_model: 'story',
    models_cache: [],
    has_api_key: false,
    api_key_masked: null,
    extra_header_names: [],
    ...times,
  }),
  active_leaf_message_id: 'cue',
  state: null,
  preset: null,
  persona: null,
  memory: null,
  has_branches: false,
  lorebooks: [],
  messages: [marker],
  illustrations: [],
  regex_scripts: [],
  ...times,
} as ChatDetail;
const originalState = useChat.getState();
afterEach(() => {
  vi.restoreAllMocks();
  useChat.setState(originalState);
  useAccount.setState({ account: undefined });
});
const click = (name: string) => act(() => dom.button(name).click());
test.each([false, true])('runs a director preset with an unsent draft (player=%s)', async (player) => {
  useAccount.setState({
    account: { user: { role: player ? 'player' : 'admin' } } as ReturnType<typeof useAccount.getState>['account'],
  });
  const generate = vi.fn();
  useChat.setState({ drafts: { room: '未发送草稿' }, generate });
  await dom.render(<Composer chat={chat} />);
  await click('导演');
  expect(!!document.querySelector('[aria-label="导演补充说明"]')).toBe(!player);
  if (!player) {
    const input = document.querySelector<HTMLInputElement>('[aria-label="导演补充说明"]')!;
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(() => { input.dispatchEvent(enter); });
    expect(enter.defaultPrevented).toBe(true);
    expect(generate).not.toHaveBeenCalled();
  }
  await click('收起导演面板');
  expect(document.querySelector('.scene-director')).toBeNull();
  await click('导演');
  await click('次日清晨');
  await click('直接演这一幕');
  expect(generate).toHaveBeenCalledWith('room', { mode: 'scene_cue', sceneCue });
  expect(useChat.getState().drafts.room).toBe('未发送草稿');
});
test('arms, edits and attaches to a single send', async () => {
  const generate = vi.fn();
  useChat.setState({ drafts: {}, generate });
  await dom.render(<Composer chat={chat} />);
  await click('导演');
  await click('次日清晨');
  await click('附带到下条消息');
  expect(document.querySelector('.composer-cue-banner')?.textContent).toContain('次日清晨');
  await click('修改');
  expect(dom.button('次日清晨').getAttribute('aria-pressed')).toBe('true');
  await act(() => useChat.getState().setDraft('room', '启程。'));
  await click('随当前草稿发送');
  expect(generate).toHaveBeenLastCalledWith('room', { mode: 'send', content: '启程。', sceneCue });
  expect(document.querySelector('.composer-cue-banner')).toBeNull();
  await click('发送');
  expect(generate.mock.lastCall).toStrictEqual(['room', { mode: 'send', content: '启程。' }]);
});
test('renders the divider and shows the active scene in the theater', async () => {
  await dom.render(
    <MessageBubble chat={chat} message={marker} latestAssistant={false} onConfirm={() => {}} remove={async () => {}} />,
  );
  const divider = document.querySelector('.message-scene-cue')!;
  expect(divider.textContent).toContain('次日清晨');
  expect(divider.querySelector('.message-avatar, [aria-label="朗读消息"], [aria-label="快捷重写"]')).toBeNull();
  await dom.render(<VisualNovelStage chat={chat} />);
  expect(document.querySelector('.vn-dialogue.is-scene-cue .vn-cue-text')?.textContent).toContain('次日清晨');
  expect(document.querySelector('.vn-scene-badge')).toBeNull();
  expect(document.querySelector('.vn-speaker')?.textContent).toBe('切时间');
  const reply = messageSchema.parse({
    id: 'reply',
    chat_id: 'room',
    role: 'assistant',
    parent_id: 'cue',
    seq: 2,
    content: '清晨的风推开了窗。',
    swipes: ['清晨的风推开了窗。'],
    active_swipe_index: 0,
    token_count: 0,
    metadata: {},
    ...times,
  });
  await dom.render(<VisualNovelStage chat={{ ...chat, active_leaf_message_id: 'reply', messages: [marker, reply] }} />);
  expect(document.querySelector('.vn-scene-badge')?.textContent).toContain('次日清晨');
  expect(document.querySelector('.vn-speaker')?.textContent).toBe('旅人');
});
test.each(['scene_cue', 'send'] as const)('inserts the SSE marker before the %s turn', async (mode) => {
  const initial = { ...chat, messages: [] };
  useChat.setState({ id: chat.id, detail: initial, drafts: { room: '草稿' } });
  const gate = Promise.withResolvers<void>();
  vi.spyOn(chatsApi, 'get').mockResolvedValue(initial);
  vi.spyOn(chatsApi, 'stream').mockImplementation(async (_id, _input, _signal, emit) => {
    emit({
      event: 'start',
      data: { cueMessage: marker, assistantMessageId: 'reply', ...(mode === 'send' && { userMessageId: 'user' }) },
    });
    await gate.promise;
  });
  const work = useChat
    .getState()
    .generate('room', mode === 'send' ? { mode, content: '草稿', sceneCue } : { mode, sceneCue });
  expect(useChat.getState().detail?.messages.map((m) => m.id)).toEqual(
    mode === 'send' ? ['cue', 'user', 'reply'] : ['cue', 'reply'],
  );
  expect(useChat.getState().drafts.room).toBe(mode === 'send' ? '' : '草稿');
  gate.resolve();
  await work;
});
