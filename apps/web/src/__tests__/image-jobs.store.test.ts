// @vitest-environment happy-dom
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { imageJobSchema } from '@tavern/shared';
import { ApiError } from '../api/client';
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  cancel: vi.fn(),
  load: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../api/image-jobs', () => ({ imageJobsApi: mocks }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock('../stores/catalog.store', () => ({ useCatalog: { getState: () => mocks } }));
vi.mock('../stores/chat.store', () => ({ useChat: { getState: () => mocks } }));
vi.mock('../stores/ui.store', () => ({ useUI: { getState: () => ({ view: 'chats', recordId: 'chat' }) } }));
import { connectImageJobs, useImageJobs } from '../stores/image-jobs.store';

const job = imageJobSchema.parse({
  id: 'id',
  kind: 'chat_illustration',
  status: 'rendering',
  target_id: 'chat',
  target_label: 'Guide',
  dedupe_key: 'chat:chat:m:0',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
});
const store = useImageJobs.getState;
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});
afterEach(() => {
  store().reset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
test('restores progress on mount, pauses when hidden, resumes on foreground and online', async () => {
  mocks.list.mockResolvedValue({ jobs: [job] });
  const disconnect = connectImageJobs();
  await store().sync();
  expect(store().initialized).toBe(true);
  expect(store().pollTimer).toBeDefined();
  await vi.advanceTimersByTimeAsync(1500);
  expect(mocks.list).toHaveBeenCalledTimes(2);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(store().pollTimer).toBeUndefined();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  mocks.list.mockResolvedValue({ jobs: [{ ...job, status: 'succeeded' }] });
  document.dispatchEvent(new Event('visibilitychange'));
  await store().sync();
  expect(mocks.load).toHaveBeenCalledWith('chat');
  expect(store().pollTimer).toBeUndefined();
  window.dispatchEvent(new Event('online'));
  await store().sync();
  expect(mocks.success).toHaveBeenCalledTimes(1);
  disconnect();
});
test.each(['character_art', 'world_art', 'creator_art'] as const)('delivers one completion for %s', async (kind) => {
  useImageJobs.setState({ jobs: { id: { ...job, kind } } });
  mocks.list.mockResolvedValue({ jobs: [{ ...job, kind, status: 'succeeded' }] });
  const listener = vi.fn();
  window.addEventListener('tavern:image-generated', listener);
  await store().sync();
  await store().sync();
  expect(listener).toHaveBeenCalledTimes(1);
  if (kind !== 'creator_art')
    expect(mocks.refresh.mock.calls[0][0]).toBe(kind === 'character_art' ? 'characters' : 'lorebooks');
  window.removeEventListener('tavern:image-generated', listener);
});
test('attaches to duplicate jobs and cancels through the server', async () => {
  mocks.create.mockRejectedValue(new ApiError('已有任务', 'IMAGE_JOB_ACTIVE', 409, undefined, { job }));
  await store().enqueue({ kind: 'chat_illustration', chat_id: 'chat', message_id: 'm', auto_prompt: true, args: {} });
  expect(store().jobs.id).toEqual(job);
  expect(store().pollTimer).toBeDefined();
  mocks.cancel.mockResolvedValue({ job: { ...job, status: 'cancelled' } });
  await store().cancel('id');
  expect(store().jobs.id.status).toBe('cancelled');
  expect(store().pollTimer).toBeUndefined();
  expect(mocks.error).not.toHaveBeenCalled();
});
