// @vitest-environment happy-dom
import type { ChatDetail, Message } from '@tavern/shared';
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { charactersApi } from '../api/characters';
import { imageApi } from '../api/illustrations';
import ArtGeneratorModal from '../components/illustrations/ArtGeneratorModal';
import { IllustrationControls } from '../components/illustrations/IllustrationControls';
import { useImageJobs } from '../stores/image-jobs.store';
import { useDom } from './dom-fixture';

const state = vi.hoisted(() => ({
  providers: [] as { id: string; name: string; type: string; default_model: string; default_style: string; is_default: boolean }[],
  refresh: vi.fn(),
}));
vi.mock('../stores/catalog.store', () => ({
  useCatalog: (select: (s: unknown) => unknown) => select({ imageProviders: state.providers, refresh: state.refresh }),
}));
vi.mock('../components/ui', async (original) => ({
  ...(await original<typeof import('../components/ui')>()),
  Dialog: ({ open, children, footer }: { open: boolean; children: ReactNode; footer: ReactNode }) =>
    open ? <div>{children}{footer}</div> : null,
}));

const dom = useDom();
const click = (name: string) => act(() => dom.button(name).click());
const chat = { id: 'room', model: 'text', provider: {}, illustrations: [] } as unknown as ChatDetail;
const message = { id: 'm', active_swipe_index: 0, content: '窗外下着细雨。' } as Message;

beforeEach(() => {
  state.providers = [
    { id: 'gpt', name: 'GPT Art', type: 'openai_compatible', default_model: 'gpt-image-2.6-sunburst', default_style: 'anime', is_default: true },
    { id: 'comfy', name: 'Comfy', type: 'comfyui', default_model: 'model.safetensors', default_style: 'anime', is_default: false },
  ];
  useImageJobs.setState({ jobs: {} });
});
afterEach(() => vi.restoreAllMocks());

test('ArtGeneratorModal defaults to static and passes optional GIF settings only when enabled on openai_compatible providers', async () => {
  const promptApi = vi.spyOn(charactersApi, 'artPrompt').mockResolvedValue({ prompt: 'Rainy window', fallback: false });
  const enqueue = vi.spyOn(useImageJobs.getState(), 'enqueue').mockResolvedValue({} as never);

  await dom.render(<ArtGeneratorModal mode="character" id="card" target="portrait" close={() => {}} />);
  expect(dom.button('静态图').getAttribute('aria-pressed')).toBe('true');
  expect(dom.button('动态 GIF').getAttribute('aria-pressed')).toBe('false');

  await click('开始生图');
  expect(enqueue.mock.calls[0][0]).toMatchObject({ kind: 'character_art', args: { target: 'portrait' } });
  expect((enqueue.mock.calls[0][0] as { args: Record<string, unknown> }).args.output_format).toBeUndefined();

  await click('动态 GIF');
  expect(document.querySelector('[aria-label="帧数"]')).toBeDefined();
  expect(document.querySelector('[aria-label="帧间隔"]')).toBeDefined();
  expect(dom.button('发丝衣袂随风飘动')).toBeDefined();

  await click('生成默认提示词');
  expect(promptApi.mock.calls[0][1]).toMatchObject({ output_format: 'gif' });
  expect(dom.button('AI 转为动图润色')).toBeDefined();

  await click('开始生图');
  expect(enqueue.mock.calls[1][0]).toMatchObject({
    kind: 'character_art',
    args: { output_format: 'gif', frame_count: 9, frame_duration_ms: 200 },
  });

  await click('静态图');
  await click('开始生图');
  expect((enqueue.mock.calls[2][0] as { args: Record<string, unknown> }).args.output_format).toBeUndefined();
});

test('IllustrationControls hides GIF toggle for non-GPT providers and forwards optional GIF params when enabled', async () => {
  const enqueue = vi.spyOn(useImageJobs.getState(), 'enqueue').mockResolvedValue({} as never);
  vi.spyOn(imageApi, 'prompt').mockResolvedValue({ prompt: 'Looping rain', style: 'anime', swipeIndex: 0 });

  state.providers = [
    { id: 'comfy', name: 'Comfy', type: 'comfyui', default_model: 'model.safetensors', default_style: 'anime', is_default: true },
  ];
  await dom.render(<IllustrationControls chat={chat} message={message} />);
  await click('画插画');
  expect(document.querySelector('[aria-label="输出格式"]')).toBeNull();

  await dom.render(<div />);
  state.providers = [
    { id: 'gpt', name: 'GPT Art', type: 'openai_compatible', default_model: 'gpt-image-2.6-flare', default_style: 'anime', is_default: true },
  ];
  await dom.render(<IllustrationControls chat={chat} message={message} />);
  await click('画插画');
  expect(dom.button('静态图').getAttribute('aria-pressed')).toBe('true');

  await click('动态 GIF');
  await click('生成插画');
  expect(enqueue.mock.calls[0][0]).toMatchObject({
    kind: 'chat_illustration',
    args: { outputFormat: 'gif', frameCount: 9, frameDurationMs: 200 },
  });
});
