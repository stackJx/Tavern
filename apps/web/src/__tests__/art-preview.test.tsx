// @vitest-environment happy-dom
import { imageJobSchema } from '@tavern/shared';
import { useImageJobs } from '../stores/image-jobs.store';
import { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { useDom } from './dom-fixture';

const mocks = vi.hoisted(() => ({ get:vi.fn().mockResolvedValue({id:"character"}), refresh: vi.fn(), saveVisualAnchor: vi.fn() }));
vi.mock('../api/characters', () => ({ charactersApi: { get: mocks.get, saveVisualAnchor: mocks.saveVisualAnchor } }));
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

test('restores an active portrait after closing and saves the completed visual anchor', async () => {
  const close=vi.fn();
  const onGenerated=vi.fn();
  const job=imageJobSchema.parse({id:'art1',kind:'character_art',status:'rendering',target_id:'character',
    target_label:'Guide',dedupe_key:'character:character:portrait:',request:{args:{target:'portrait'}},
    started_at:new Date().toISOString(),created_at:new Date().toISOString(),updated_at:new Date().toISOString()});
  useImageJobs.setState({jobs:{[job.id]:job}});
  await dom.render(<ArtGeneratorModal mode="character" id="character" close={close} onGenerated={onGenerated}/>);
  expect(document.querySelector('.art-preview')?.textContent).toMatch(/正在绘制图片（\d+s）/);
  await act(()=>dom.button('后台继续').click());expect(close).toHaveBeenCalled();
  await dom.render(<div/>);
  useImageJobs.setState({jobs:{[job.id]:{...job,status:'succeeded',result:{
    asset_path:'character/portrait.png',prompt:'Portrait',extracted_anchor:'Dark-blue hair',negative_prompt:'blur'}}}});
  await dom.render(<ArtGeneratorModal mode="character" id="character" target="portrait" close={close} onGenerated={onGenerated}/>);
  expect(document.querySelector('.art-preview img')?.getAttribute('src')).toContain('portrait.png');
  expect(onGenerated).toHaveBeenCalledWith({id:'character'});
  const updated={id:'character',extensions:{tavern_visual_anchor:'Dark-blue hair'}};
  mocks.saveVisualAnchor.mockResolvedValueOnce(updated);
  await act(()=>dom.button('将此次人物特征存为外观锚点').click());
  expect(mocks.saveVisualAnchor).toHaveBeenCalledWith('character','Dark-blue hair');
  expect(onGenerated).toHaveBeenLastCalledWith(updated);
  expect(dom.button('已保存外观锚点').disabled).toBe(true);
});

test('retains the first preview while a second image renders, then replaces it on success', async () => {
  const first = imageJobSchema.parse({
    id: 'first', kind: 'character_art', target_id: 'repeat', target_label: 'Guide', status: 'succeeded',
    dedupe_key: 'character:repeat:avatar:', request: { args: { target: 'avatar' } },
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:01Z',
    result: { asset_path: 'repeat/first.png', prompt: 'First portrait' },
  });
  useImageJobs.setState({jobs: {first}});
  await dom.render(<ArtGeneratorModal mode="character" id="repeat" close={() => {}} />);
  const next = { ...first, id: 'second', status: 'rendering' as const, result: null, created_at: new Date().toISOString() };
  await act(() => useImageJobs.setState({jobs: {first, second: next}}));
  const preview = document.querySelector('.art-preview')!;
  expect(preview.querySelector('img')?.getAttribute('src')).toContain('first.png');
  expect(preview.querySelector('.art-generating-overlay')?.textContent).toContain('正在绘制图片');
  await act(() => useImageJobs.setState({jobs: {first, second: {...next, status: 'succeeded',
    result: { asset_path: 'repeat/second.png', prompt: 'Second portrait' }}}}));
  expect(preview.querySelector('.art-generating-overlay')).toBeNull();
  expect(preview.querySelector('img')?.getAttribute('src')).toContain('second.png');
});
