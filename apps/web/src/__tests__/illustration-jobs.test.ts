import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(), create: vi.fn(), load: vi.fn(), success: vi.fn(), reportError: vi.fn(),
  route: { view: 'chats', recordId: 'chat' },
  chat: { id: 'chat', detail: { id: 'chat', illustrations: [] as { id: string }[] } },
}));
vi.mock('../api/illustrations', () => ({ imageApi: mocks }));
vi.mock('../lib/actions', () => ({ reportError: mocks.reportError }));
vi.mock('sonner', () => ({ toast: { success: mocks.success } }));
vi.mock('../stores/ui.store', () => ({ useUI: { getState: () => mocks.route } }));
vi.mock('../stores/chat.store', () => ({ useChat: {
  getState: () => ({ ...mocks.chat, load: mocks.load }),
  setState: (update: (state: typeof mocks.chat) => Partial<typeof mocks.chat>) => Object.assign(mocks.chat, update(mocks.chat)),
} }));

import { useIllustrationJobs } from '../stores/illustration-jobs.store';

const input = { chatId: 'chat', messageId: 'scene', autoPrompt: true, request: { swipeIndex: 1 } };
const key = 'chat:scene:1';
const pending = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

beforeEach(() => {
  vi.resetAllMocks();
  useIllustrationJobs.setState({ jobs: {} });
  mocks.route.view = 'chats';
  mocks.chat.detail.illustrations = [];
});

test('survives removal of the UI subscriber and navigation, passing the refined prompt to image generation', async () => {
  const prompt = pending<{ prompt: string }>();
  const image = pending<{ id: string }>();
  mocks.prompt.mockReturnValue(prompt.promise);
  mocks.create.mockReturnValue(image.promise);
  const observed = vi.fn();
  const unsubscribe = useIllustrationJobs.subscribe(observed);
  const store = useIllustrationJobs.getState();
  expect(store.startJob(input)).toBe(true);
  expect(store.startJob(input)).toBe(false);
  const { controller, phase } = useIllustrationJobs.getState().jobs[key];
  expect(phase).toBe('prompt');
  expect(observed).toHaveBeenCalled();
  unsubscribe();
  mocks.route.view = 'characters';
  prompt.resolve({ prompt: 'A rainy alley' });
  await vi.waitFor(() => expect(useIllustrationJobs.getState().jobs[key]?.phase).toBe('image'));
  expect(mocks.create).toHaveBeenCalledWith('chat', 'scene', { swipeIndex: 1, prompt: 'A rainy alley' }, controller.signal);
  expect(controller.signal.aborted).toBe(false);
  image.resolve({ id: 'art' });
  await vi.waitFor(() => expect(useIllustrationJobs.getState().jobs).toEqual({}));
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.success).toHaveBeenCalledWith('剧情插画已生成');
});

test('cancels during refinement and skips rendering and error notifications', async () => {
  const work = pending<{ prompt: string }>();
  mocks.prompt.mockReturnValue(work.promise);
  const store = useIllustrationJobs.getState();
  store.startJob(input);
  const { controller } = useIllustrationJobs.getState().jobs[key];
  store.cancelJob(key);
  expect(controller.signal.aborted).toBe(true);
  work.resolve({ prompt: 'A rainy alley' });
  await vi.waitFor(() => expect(useIllustrationJobs.getState().jobs).toEqual({}));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.reportError).not.toHaveBeenCalled();
  expect(mocks.success).not.toHaveBeenCalled();
});

test('uses a manual prompt and refreshes the current chat on success', async () => {
  mocks.create.mockResolvedValue({ id: 'art' });
  useIllustrationJobs.getState().startJob({ ...input, request: { swipeIndex: 1, prompt: 'Manual drawing' } });
  expect(useIllustrationJobs.getState().jobs[key]?.phase).toBe('image');
  await vi.waitFor(() => expect(useIllustrationJobs.getState().jobs).toEqual({}));
  expect(mocks.prompt).not.toHaveBeenCalled();
  expect(mocks.chat.detail.illustrations).toEqual([{ id: 'art' }]);
  expect(mocks.load).toHaveBeenCalledWith('chat');
});

test('forwards returned negativePrompt and supports one-line lightbox refinement', async () => {
  mocks.prompt.mockResolvedValue({ prompt: 'Refined rainy alley', negativePrompt: 'blurry, text' });
  mocks.create.mockResolvedValue({ id: 'art-refined' });
  useIllustrationJobs.getState().startJob({
    chatId: 'chat',
    messageId: 'scene',
    autoPrompt: true,
    request: { swipeIndex: 1, basePrompt: 'Original alley', refineInstruction: '加雨水反光' },
  });
  await vi.waitFor(() => expect(useIllustrationJobs.getState().jobs).toEqual({}));
  expect(mocks.prompt).toHaveBeenCalledWith(
    'chat',
    'scene',
    { swipeIndex: 1, basePrompt: 'Original alley', refineInstruction: '加雨水反光' },
    expect.any(AbortSignal),
  );
  expect(mocks.create).toHaveBeenCalledWith(
    'chat',
    'scene',
    { swipeIndex: 1, basePrompt: 'Original alley', refineInstruction: '加雨水反光', prompt: 'Refined rainy alley', negativePrompt: 'blurry, text' },
    expect.any(AbortSignal),
  );
});
