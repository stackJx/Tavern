// @vitest-environment happy-dom
import { characterInputSchema, chatInputSchema, messageSchema } from '@tavern/shared';
import type { ChatDetail } from '@tavern/shared';
import { act } from 'react';
import { expect, test, vi } from 'vitest';
import { useDom } from './dom-fixture';

vi.mock('../components/chat/Markdown', () => ({ default: ({ children }: { children: string }) => <p>{children}</p> }));

import VisualNovelStage from '../components/chat/VisualNovelStage';

const dom = useDom();
const times = { created_at: '', updated_at: '' };
const content = '灯笼亮了。\n\n风吹过雨巷。';
function fixture(hasAlpha: boolean, enabled = true, hudPosition: 'top' | 'drawer' = 'top'): ChatDetail {
  const character = { ...characterInputSchema.parse({
    name: 'Luna', assets: [{ type: 'portrait', name: '主立绘', uri: 'embedded://assets/portrait.png', has_alpha: hasAlpha }],
    state_config: { mode: 'declarative', hud_position: hudPosition, fields: [{ key: 'focus', label: '专注', type: 'number', default_value: 25 }] },
  }), id: 'luna', ...times };
  const message = messageSchema.parse({
    id: 'reply', chat_id: 'chat', role: 'assistant', parent_id: null, seq: 1, content, swipes: [content],
    active_swipe_index: 0, token_count: 0, metadata: {}, ...times,
  });
  return {
    ...chatInputSchema.parse({ title: 'Story', character_id: 'luna', visual_config: { vn_mode: true },
      pacing_config: { vn_paragraph_paging: true }, state_enabled: enabled }),
    id: 'chat', ...times, character, messages: [message], active_leaf_message_id: message.id,
    illustrations: [], state: null, persona: null, preset: null, provider: null, model: null,
    regex_scripts: [], lorebooks: [], memory: null, has_branches: false,
  };
}

function press(key: string) {
  return act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true })); });
}

test('toggles the gallery from H and the action button, preserves the portrait and hides top HUD and composer', async () => {
  await dom.render(<VisualNovelStage chat={fixture(false)} />);
  expect(document.querySelector('.vn-portrait-soft')).not.toBeNull();
  await act(async () => { await import('../components/state/StateHudPanel'); });
  await vi.waitFor(() => expect(document.querySelector('.vn-hud-dock .state-hud')).not.toBeNull());
  expect(dom.button('剧情状态').getAttribute('aria-expanded')).toBe('false');
  await press('H');
  expect(document.querySelector('.vn-hud-dock')).toBeNull();
  expect(document.querySelector('.vn-dialogue')?.hasAttribute('hidden')).toBe(true);
  expect(document.querySelector('.composer-input')?.closest('[hidden]')).not.toBeNull();
  expect(document.querySelector('.vn-portrait-soft')).not.toBeNull();
  await press('Escape');
  expect(document.querySelector('.vn-dialogue')?.hasAttribute('hidden')).toBe(false);
  expect(document.activeElement).toBe(dom.button('隐藏界面'));
  await act(() => dom.button('隐藏界面').click());
  await act(() => dom.button('点击任意处或按 H 恢复对话').click());
  expect(document.querySelector('.vn-gallery-restore')).toBeNull();
});

test('leaves transparent portraits unframed and focuses the composer from the last beat', async () => {
  await dom.render(<VisualNovelStage chat={fixture(true, false)} />);
  expect(document.querySelector('.vn-portrait')).not.toBeNull();
  expect(document.querySelector('.vn-portrait-soft')).toBeNull();
  expect(document.querySelector('.vn-hud-dock')).toBeNull();
  await act(() => dom.button('下一拍').click());
  expect(dom.button('重看第 1 拍')).toBeDefined();
  await act(() => dom.button('去回复').click());
  expect(document.activeElement).toBe(document.querySelector('.composer-input'));
  await press('h');
  expect(document.querySelector('.vn-gallery-restore')).toBeNull();
});

test('leaves drawer HUD placement to the session drawer', async () => {
  await dom.render(<VisualNovelStage chat={fixture(false, true, 'drawer')} />);
  expect(document.querySelector('.vn-hud-dock')).toBeNull();
});
