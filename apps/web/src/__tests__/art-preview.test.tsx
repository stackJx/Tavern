// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { useDom } from './dom-fixture';

const mocks = vi.hoisted(() => ({ generateArt: vi.fn(), refresh: vi.fn(), saveVisualAnchor: vi.fn() }));
vi.mock('../api/characters', () => ({ charactersApi: { generateArt: mocks.generateArt, saveVisualAnchor: mocks.saveVisualAnchor } }));
vi.mock('../stores/catalog.store', () => ({ useCatalog: (select: (state: unknown) => unknown) =>
  select({ imageProviders: [{ id: 'provider', name: 'Painter' }], refresh: mocks.refresh }) }));
vi.mock('../components/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('../components/ui')>(),
  Dialog: ({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) => <div>{children}{footer}</div>,
}));

import { PreviewImage } from '../components/illustrations/ArtPreview';
import ArtGeneratorModal from '../components/illustrations/ArtGeneratorModal';

const dom = useDom();
afterEach(() => vi.restoreAllMocks());

test.each([256, 0])('uses the actual image dimensions when decode rejects (%i px)', async (width) => {
  await dom.render(<PreviewImage path="character/old.webp" alt="历史图片" />);
  expect(document.body.textContent).toContain('正在加载预览…');
  expect(document.body.textContent).not.toContain('图片已生成');
  const image = document.querySelector('img')!;
  Object.defineProperty(image, 'naturalWidth', { value: width });
  Object.defineProperty(image, 'decode', { value: vi.fn().mockRejectedValue(new Error('Special format')) });
  await act(() => { image.dispatchEvent(new Event('load')); });
  expect(image.dataset.loaded).toBe(String(width > 0));
  expect(document.body.textContent?.includes('图片加载失败')).toBe(width === 0);
});

test('keeps the first and repeat generation timers inside the preview', async () => {
  const first = Promise.withResolvers<unknown>();
  const repeat = Promise.withResolvers<unknown>();
  const notify = Promise.withResolvers<void>();
  mocks.generateArt.mockReturnValueOnce(first.promise).mockReturnValueOnce(repeat.promise);
  await dom.render(<ArtGeneratorModal mode="character" id="character" close={() => {}} onGenerated={() => notify.promise} />);
  await act(() => dom.button('开始生图').click());
  const preview = document.querySelector('.art-preview')!;
  expect(preview.querySelector('.art-placeholder')?.textContent).toMatch(/正在生成图片（\d+s）…/);
  await act(() => first.resolve({ asset: { asset_path: 'character/first.png', prompt: 'Portrait' } }));
  expect(preview.querySelector('.art-generating-overlay')).toBeNull();
  await act(() => notify.resolve());
  await act(() => dom.button('再生成一张').click());
  expect(preview.querySelector('img')?.getAttribute('src')).toContain('first.png');
  expect(preview.querySelector('.art-generating-overlay')?.textContent).toMatch(/正在生成新图片（\d+s）…/);
  await act(() => repeat.resolve({ asset: { asset_path: 'character/second.png', prompt: 'Portrait' } }));
  expect(preview.querySelector('.art-generating-overlay')).toBeNull();
  expect(preview.querySelector('img')?.getAttribute('src')).toContain('second.png');
});

test('saves the successful portrait prompt as a fixed visual anchor', async () => {
  const updated = { id: 'character', extensions: { tavern_visual_anchor: 'Dark-blue hair' } };
  const onGenerated = vi.fn();
  mocks.generateArt.mockResolvedValueOnce({ asset: { asset_path: 'character/portrait.png', prompt: 'Dark-blue hair' } });
  mocks.saveVisualAnchor.mockResolvedValueOnce(updated);
  await dom.render(<ArtGeneratorModal mode="character" id="character" target="portrait" close={() => {}} onGenerated={onGenerated} />);
  await act(() => dom.button('开始生图').click());
  await act(() => dom.button('将此次人物特征存为外观锚点').click());
  expect(mocks.saveVisualAnchor).toHaveBeenCalledWith('character', 'Dark-blue hair');
  expect(onGenerated).toHaveBeenLastCalledWith(updated);
  expect(dom.button('已保存外观锚点').disabled).toBe(true);
});
