// @vitest-environment happy-dom
import type { ChatDetail, Message, MessageIllustration } from '@tavern/shared';
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { charactersApi } from '../api/characters';
import { imageApi } from '../api/illustrations';
import ArtGeneratorModal from '../components/illustrations/ArtGeneratorModal';
import { IllustrationControls } from '../components/illustrations/IllustrationControls';
import { useImageJobs } from '../stores/image-jobs.store';
import { useDom } from './dom-fixture';

const painters = [{ id: 'p', name: 'Comfy', type: 'comfyui', default_style: 'anime', is_default: true }];
vi.mock('../stores/catalog.store', () => ({
  useCatalog: (select: (s: unknown) => unknown) => select({ imageProviders: painters, refresh: refreshMock }),
}));
const refreshMock = vi.fn();
vi.mock('../components/ui', async (original) => ({
  ...(await original<typeof import('../components/ui')>()),
  Dialog: ({ open, children, footer }: { open: boolean; children: ReactNode; footer: ReactNode }) =>
    open ? (
      <div>
        {children}
        {footer}
      </div>
    ) : null,
}));
const dom = useDom();
const click = (name: string) => act(() => dom.button(name).click());
const boxes = () => Array.from(document.querySelectorAll('textarea')).map((x) => x.value);
const idea = () => document.querySelector<HTMLInputElement>('[aria-label="修改或润色提示词的想法"]')!;
const chat = { id: 'room', model: 'text', provider: {}, illustrations: [] } as unknown as ChatDetail;
const message = { id: 'm', active_swipe_index: 0, content: '雨后街头。' } as Message;
afterEach(() => vi.restoreAllMocks());
beforeEach(() => useImageJobs.setState({ jobs: {} }));
test('seeds management art, edits twice, undoes and restores both default fields locally', async () => {
  let n = 0;
  const api = vi.spyOn(charactersApi, 'artPrompt').mockImplementation(async () => ({
    prompt: 'version ' + ++n,
    negative_prompt: 'negative ' + n,
    change_note: '修改 ' + n,
    fallback: false,
    dialect: 'booru_tags',
  }));
  await dom.render(<ArtGeneratorModal mode="character" id="card" target="portrait" close={() => {}} />);
  await click('生成默认提示词');
  await click('拉近特写');
  await click('按想法修改提示词');
  expect(api.mock.calls[1][1]).toMatchObject({
    current_prompt: 'version 1',
    current_negative_prompt: 'negative 1',
    refine_instruction: '拉近特写',
    aspect_ratio: '3:4',
  });
  await click('AI 再润色');
  expect(boxes()).toContain('version 3');
  expect(document.body.textContent).toContain('修改 3');
  await click('还原上一版');
  expect(boxes()).toEqual(expect.arrayContaining(['version 2', 'negative 2']));
  await click('恢复默认提示词');
  expect(boxes()).toEqual(expect.arrayContaining(['version 1', 'negative 1']));
  expect(api).toHaveBeenCalledTimes(3);
  await click('重生成默认词');
  expect(api.mock.calls[3][1].current_prompt).toBeUndefined();
});
test('can start with an idea before generating default management art', async () => {
  const api = vi.spyOn(charactersApi, 'artPrompt').mockResolvedValue({ prompt: 'rainy light', fallback: false });
  await dom.render(<ArtGeneratorModal mode="character" id="card" close={() => {}} />);
  await click('转为雨夜冷色调');
  await click('按想法生成提示词');
  expect(api.mock.calls[0][1]).toMatchObject({ current_prompt: undefined, refine_instruction: '转为雨夜冷色调' });
  expect(boxes()).toContain('rainy light');
});
test('chat auto-seeds once, consumes Enter, deduplicates chips, and preserves ideas after cancellation or failure', async () => {
  const api = vi
    .spyOn(imageApi, 'prompt')
    .mockResolvedValue({ prompt: 'default', negativePrompt: 'crowd', style: 'anime', swipeIndex: 0 });
  const enqueue = vi.spyOn(useImageJobs.getState(), 'enqueue');
  await dom.render(<IllustrationControls chat={chat} message={message} />);
  await click('画插画');
  await click('调整与润色提示词');
  expect(api).toHaveBeenCalledTimes(1);
  await click('智能一键生成');
  await click('调整与润色提示词');
  expect(api).toHaveBeenCalledTimes(1);
  await click('拉近特写');
  await click('拉近特写');
  await click('暖阳逆光氛围');
  expect(idea().value).toBe('拉近特写、暖阳逆光氛围');
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof imageApi.prompt>>>();
  api.mockReturnValueOnce(pending.promise);
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  await act(() => {
    idea().dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  expect(api.mock.calls[1][2]).toMatchObject({
    basePrompt: 'default',
    baseNegativePrompt: 'crowd',
    refineInstruction: idea().value,
  });
  await click('取消润色');
  expect(api.mock.calls[1][3]?.aborted).toBe(true);
  await act(() => pending.resolve({ prompt: 'late', style: 'anime', swipeIndex: 0 }));
  api.mockRejectedValueOnce(new Error('offline'));
  await click('按想法修改提示词');
  expect(idea().value).toBe('拉近特写、暖阳逆光氛围');
  expect(boxes()).toContain('default');
  expect(enqueue).not.toHaveBeenCalled();
});
test('uses the lightbox image prompt as the default for redraw without fetching a replacement', async () => {
  const art = {
    id: 'old',
    message_id: 'm',
    swipe_index: 0,
    prompt_used: 'original image',
    style: 'anime',
    asset_path: 'a.png',
  } as MessageIllustration;
  const api = vi.spyOn(imageApi, 'prompt').mockResolvedValue({ prompt: 'new portrait', style: 'anime', swipeIndex: 0 });
  await dom.render(<IllustrationControls chat={{ ...chat, illustrations: [art] }} message={message} thumbnails />);
  await click('查看剧情插画 1');
  await click('重画');
  expect(api).not.toHaveBeenCalled();
  expect(boxes()).toContain('original image');
  await click('AI 再润色');
  await click('恢复默认提示词');
  expect(boxes()).toContain('original image');
});
