// @vitest-environment happy-dom
import {
  characterInputSchema,
  chatInputSchema,
  messageSchema,
  pacingConfigSchema,
  publicProviderSchema,
  type ChatDetail,
} from '@tavern/shared';
import { act } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Composer } from '../components/chat/Composer';
import { MessageBubble } from '../components/chat/MessageBubble';
import { PacingControls } from '../components/chat/PacingControls';
import { useAccount } from '../stores/account.store';
import { useChat } from '../stores/chat.store';
import { useDom } from './dom-fixture';

const dom = useDom();
const times = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const character = { ...characterInputSchema.parse({ name: '邵迟' }), id: 'card', ...times };
const assistantMsg = messageSchema.parse({
  id: 'm2',
  chat_id: 'room',
  role: 'assistant',
  parent_id: 'm1',
  seq: 2,
  content: '他眸色一沉。“不是修不好，而是时候未到。”',
  swipes: ['他眸色一沉。“不是修不好，而是时候未到。”'],
  active_swipe_index: 0,
  token_count: 18,
  metadata: { model: 'deepseek-chat' },
  ...times,
});
const baseChat = {
  ...chatInputSchema.parse({ title: '钟楼', character_id: 'card' }),
  id: 'room',
  character,
  model: 'deepseek-chat',
  provider: publicProviderSchema.parse({
    id: 'provider',
    type: 'openai_compatible',
    name: 'Demo',
    base_url: 'https://model.test/v1',
    default_model: 'deepseek-chat',
    models_cache: [],
    has_api_key: false,
    api_key_masked: null,
    extra_header_names: [],
    ...times,
  }),
  active_leaf_message_id: 'm2',
  state: null,
  preset: null,
  persona: null,
  memory: null,
  has_branches: false,
  lorebooks: [],
  messages: [assistantMsg],
  illustrations: [],
  regex_scripts: [],
  ...times,
} as ChatDetail;

const originalChatState = useChat.getState();

afterEach(() => {
  vi.restoreAllMocks();
  useChat.setState(originalChatState);
  useAccount.setState({ account: undefined });
});

describe('Anti-AI-slop web controls', () => {
  test('explains old reasoning-only length-limited replies instead of showing a silent empty message', async () => {
    const message = { ...assistantMsg, content: '', swipes: [''], metadata: {
      model: 'Qwen_3.8_27B_Uncensored', reasoning: '思考', finishReason: 'length', status: 'completed',
    } };
    await dom.render(<MessageBubble chat={{ ...baseChat, messages: [message] }} message={message}
      latestAssistant onConfirm={() => {}} remove={async () => {}} />);
    expect(document.body.textContent).toContain('输出额度已耗在思考上');
    expect(document.body.textContent).toContain('提高预设最大输出 Token');
  });

  test('MessageBubble quick rewrite triggers natural anti-slop regeneration', async () => {
    const generate = vi.fn();
    useChat.setState({ generate });
    await dom.render(
      <MessageBubble
        chat={baseChat}
        message={assistantMsg}
        latestAssistant
        onConfirm={() => {}}
        remove={async () => {}}
      />,
    );

    const rewriteTrigger = dom.button('快捷重写');
    await act(async () => {
      rewriteTrigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    const item = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((el) => el.textContent?.includes('去 AI 味重写')) as HTMLElement | undefined;
    expect(item).toBeDefined();
    await act(async () => {
      item!.click();
    });
    expect(generate).toHaveBeenCalledWith('room', {
      mode: 'regenerate',
      targetMessageId: 'm2',
      hint: 'natural',
    });
  });

  test('PacingControls saves dialogue_density, anti_repetition, avoid_phrases, and dialogue_prefill', async () => {
    const patch = vi.fn().mockResolvedValue(undefined);
    useChat.setState({ patch });
    await dom.render(<PacingControls chat={baseChat} />);

    const densityTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="对白密度"]')!;
    expect(densityTrigger.textContent).toContain('对白与动作均衡');
    await act(async () => {
      densityTrigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((el) => el.textContent?.includes('口语对白为主'));
    expect(option).toBeDefined();
    await act(async () => {
      option!.click();
    });
    expect(patch).toHaveBeenLastCalledWith('room', { pacing_config: { dialogue_density: 'dialogue_first' } });

    const antiRepSwitch = document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="动态防复读纠偏"]')!;
    expect(antiRepSwitch.getAttribute('aria-checked')).toBe('true');
    await act(() => antiRepSwitch.click());
    expect(patch).toHaveBeenLastCalledWith('room', { pacing_config: { anti_repetition: false } });

    const prefillSwitch = document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="对白直出预填充（实验）"]')!;
    expect(prefillSwitch.getAttribute('aria-checked')).toBe('false');
    await act(() => prefillSwitch.click());
    expect(patch).toHaveBeenLastCalledWith('room', { pacing_config: { dialogue_prefill: true } });

    const tagInput = document.querySelector<HTMLInputElement>('input[aria-label="个人避雷词"]')!;
    await act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(tagInput, '空气凝固');
      tagInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => {
      tagInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(patch).toHaveBeenLastCalledWith('room', { pacing_config: { avoid_phrases: ['空气凝固'] } });
  });

  test('Composer pacing popover allows quick switching of dialogue_density', async () => {
    const patch = vi.fn().mockResolvedValue(undefined);
    useChat.setState({
      patch,
      drafts: {},
      setDraft: vi.fn(),
    });
    await dom.render(
      <Composer
        chat={{
          ...baseChat,
          pacing_config: pacingConfigSchema.parse({}),
        }}
      />,
    );

    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label^="推进节奏与回复篇幅"]')!;
    await act(() => trigger.click());
    const radio = Array.from(document.querySelectorAll<HTMLLabelElement>('.composer-choices label'))
      .find((label) => label.textContent?.includes('口语对白'))
      ?.querySelector<HTMLInputElement>('input[type="radio"]');
    expect(radio).toBeTruthy();
    await act(() => radio!.click());
    expect(patch).toHaveBeenCalledWith('room', { pacing_config: { dialogue_density: 'dialogue_first' } });
  });
});
