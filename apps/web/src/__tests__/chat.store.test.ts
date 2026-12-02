import type { ChatDetail } from '@tavern/shared';
import { beforeEach, expect, test, vi } from 'vitest';

// All effects are in-memory. No HTTP, browser storage, account, or model calls.
const mocks = vi.hoisted(() => ({ get: vi.fn(), refresh: vi.fn(), navigate: vi.fn(), reportError: vi.fn(), info: vi.fn() }));
vi.mock('../api/chats', () => ({ chatsApi: { get: mocks.get } }));
vi.mock('../lib/actions', () => ({ reportError: mocks.reportError }));
vi.mock('sonner', () => ({ toast: { info: mocks.info } }));
vi.mock('../stores/account.store', () => ({ useAccount: { getState: () => ({ refreshQuota: vi.fn() }) } }));
vi.mock('../stores/catalog.store', async () => {
  const { create } = await import('zustand');
  return { useCatalog: create(() => ({ chats: undefined as { id: string }[] | undefined, refresh: mocks.refresh })) };
});
vi.mock('../stores/ui.store', async () => {
  const { create } = await import('zustand');
  return { useUI: create(() => ({ view: 'chats', recordId: 'missing', navigate: mocks.navigate })) };
});

import { ApiError } from '../api/client';
import { useChat } from '../stores/chat.store';
import { useCatalog } from '../stores/catalog.store';
import { useUI } from '../stores/ui.store';

beforeEach(() => {
  vi.clearAllMocks();
  useChat.setState({ id: '', detail: undefined, loading: false, drafts: {}, generation: undefined });
  // Test fixtures only need the catalog fields that chat.store reads.
  useCatalog.setState({ chats: [{ id: 'missing' }, { id: 'next' }] as NonNullable<ReturnType<typeof useCatalog.getState>['chats']> });
  useUI.setState({ view: 'chats', recordId: 'missing' });
});

test('404 NOT_FOUND prunes stale catalog, replaces route, refreshes list and preserves unsent drafts', async () => {
  useChat.setState({ drafts: { missing: 'unsent fixture' } });
  mocks.get.mockRejectedValueOnce(new ApiError('Chat not found', 'NOT_FOUND', 404));
  await useChat.getState().load('missing');
  expect(useChat.getState()).toMatchObject({ id: '', detail: undefined, loading: false, drafts: { missing: 'unsent fixture' } });
  expect(useCatalog.getState().chats?.map(({ id }) => id)).toEqual(['next']);
  expect(mocks.navigate).toHaveBeenCalledWith('chats', 'next', true);
  expect(mocks.refresh).toHaveBeenCalledWith('chats');
  expect(mocks.reportError).not.toHaveBeenCalled();
});

test('last stale chat returns to empty route, without keeping the missing ID', async () => {
  useCatalog.setState({ chats: [{ id: 'missing' }] as NonNullable<ReturnType<typeof useCatalog.getState>['chats']> });
  mocks.get.mockRejectedValueOnce(new ApiError('Chat not found', 'NOT_FOUND', 404));
  await useChat.getState().load('missing');
  expect(mocks.navigate).toHaveBeenCalledWith('chats', undefined, true);
  expect(useCatalog.getState().chats).toEqual([]);
});

test.each([new Error('network fixture'), new ApiError('Not authorized', 'AUTH_REQUIRED', 401), new ApiError('server fixture', 'NOT_FOUND', 500), new ApiError('Character not found', 'NOT_FOUND', 404)])('unrelated failures retain route and catalog', async (error) => {
  mocks.get.mockRejectedValueOnce(error);
  await useChat.getState().load('missing');
  expect(useChat.getState().id).toBe('missing');
  expect(useCatalog.getState().chats).toHaveLength(2);
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(mocks.reportError).toHaveBeenCalledWith(error);
});

test('late 404 cannot clear or redirect a newer successful load', async () => {
  let reject!: (error: Error) => void;
  mocks.get.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  const pending = useChat.getState().load('missing');
  const detail = { id: 'next', messages: [] } as unknown as ChatDetail;
  mocks.get.mockResolvedValueOnce(detail);
  useUI.setState({ recordId: 'next' });
  await useChat.getState().load('next');
  reject(new ApiError('Chat not found', 'NOT_FOUND', 404));
  await pending;
  expect(useChat.getState()).toMatchObject({ id: 'next', detail, loading: false });
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

test('404 arriving after a view change does not navigate back to chats', async () => {
  useUI.setState({ view: 'providers', recordId: 'provider-fixture' });
  mocks.get.mockRejectedValueOnce(new ApiError('Chat not found', 'NOT_FOUND', 404));
  await useChat.getState().load('missing');
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(useUI.getState()).toMatchObject({ view: 'providers', recordId: 'provider-fixture' });
});

test('empty route does not request a chat', async () => {
  await useChat.getState().load('');
  expect(mocks.get).not.toHaveBeenCalled();
});
