// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AiCreatorSessionDetail } from '@tavern/shared';
import { useDom } from './dom-fixture';
import { aiCreatorApi } from '../api/ai-creator';
import { ApiError } from '../api/client';
import AiCreatorModal from '../components/ai-assist/AiCreatorModal';

vi.mock('../api/ai-creator', () => ({ aiCreatorApi: {
  list: vi.fn(), get: vi.fn(), create: vi.fn(), generation: vi.fn(), stream: vi.fn(), abort: vi.fn(), update: vi.fn(),
} }));
vi.mock('../components/illustrations/use-art-completion', () => ({ useArtCompletion: () => {} }));
vi.mock('../components/ai-assist/CreatorDraftPanel', () => ({
  CreatorDraftPanel: ({ session, onEdit }: { session: AiCreatorSessionDetail; onEdit: (draft: AiCreatorSessionDetail['current_draft'], field: string) => void }) =>
    <button aria-label="模拟编辑草案" onClick={() => onEdit({ ...session.current_draft, name: '本地未保存' }, 'name')}>编辑</button>,
  draftValid: () => true, fieldLabels: {},
}));
vi.mock('../components/chat/Markdown', () => ({ default: ({ children }: { children: string }) => <p>{children}</p> }));
vi.mock('../lib/actions', () => ({
  reportError: vi.fn(), useAction: () => ({ busy: false, run: async (fn: () => unknown) => fn() }),
}));

const dom = useDom();
const session = {
  id: 'workshop', kind: 'character', title: '草稿', status: 'draft', language: 'zh', target_character_id: null,
  provider_id: null, model_override: null, with_lorebook: true, locked_fields: [], updated_at: '2026-12-03T00:00:00Z',
  current_draft: { name: '', description: '', personality: '', scenario: '', first_mes: '', lore_entries: [] }, turns: [],
} as unknown as Extract<AiCreatorSessionDetail, { kind: 'character' }>;

beforeEach(() => {
  vi.mocked(aiCreatorApi.list).mockResolvedValue([session]);
  vi.mocked(aiCreatorApi.get).mockResolvedValue({ ...session, generation_active: false });
  vi.mocked(aiCreatorApi.generation).mockResolvedValue({ active: true, cancelling: false });
  vi.mocked(aiCreatorApi.abort).mockResolvedValue({ ok: true });
  vi.mocked(aiCreatorApi.update).mockResolvedValue(session);
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

async function send() {
  const field = document.querySelector<HTMLTextAreaElement>('[aria-label="输入共创消息"]')!;
  await act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(field, '请写初稿');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(() => dom.button('发送共创消息').click());
}

test('keeps sends disabled after disconnect, offers cancellation, and synchronizes a completed turn without replay', async () => {
  vi.mocked(aiCreatorApi.stream).mockImplementation(async (_id, _input, _signal, receive) => {
    receive({ event: 'start', data: { userTurnId: 'sent-turn', assistantTurnId: 'answer' } });
    throw new TypeError('Load failed');
  });
  await dom.render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  await send();
  expect(aiCreatorApi.stream).toHaveBeenCalledTimes(1);
  expect(document.querySelector<HTMLTextAreaElement>('textarea')?.disabled).toBe(true);
  expect(document.body.textContent).toContain('后台仍在处理');
  await act(() => dom.button('停止后台任务').click());
  expect(aiCreatorApi.abort).toHaveBeenCalledWith('workshop');
  vi.mocked(aiCreatorApi.generation).mockResolvedValue({ active: false, cancelling: false });
  vi.mocked(aiCreatorApi.get).mockResolvedValue({ ...session, generation_active: false,
    current_draft: { ...session.current_draft, name: '已恢复角色' },
    turns: [{ id: 'sent-turn', session_id: session.id, seq: 1, role: 'user', content: '请写初稿',
      changed_fields: [], draft_snapshot: null, created_at: session.updated_at }],
  });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(document.querySelector<HTMLTextAreaElement>('textarea')?.disabled).toBe(false);
  expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('');
  expect(document.body.textContent).toContain('已同步最新对话和草案');
  expect(aiCreatorApi.stream).toHaveBeenCalledTimes(1);
});

test('reopening a workshop with a running job enters recovery instead of accepting another send', async () => {
  vi.mocked(aiCreatorApi.get).mockResolvedValue({ ...session, generation_active: true });
  await dom.render(<AiCreatorModal mode="character" close={vi.fn()} />);
  expect(document.querySelector<HTMLTextAreaElement>('textarea')?.disabled).toBe(true);
  expect(dom.button('停止后台任务')).toBeTruthy();
  expect(aiCreatorApi.stream).not.toHaveBeenCalled();
});

test('preserves unsaved manual edits when a save receives 409 from another running turn', async () => {
  await dom.render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  vi.mocked(aiCreatorApi.update).mockRejectedValueOnce(new ApiError('busy', 'CREATOR_STREAM_ACTIVE', 409));
  await act(() => dom.button('模拟编辑草案').click());
  await send();
  expect(aiCreatorApi.stream).not.toHaveBeenCalled();
  vi.mocked(aiCreatorApi.generation).mockResolvedValue({ active: false, cancelling: false });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(document.body.textContent).toContain('保留你的未保存修改');
  await act(() => dom.button('保存草稿').click());
  expect(aiCreatorApi.update).toHaveBeenLastCalledWith('workshop', expect.objectContaining({
    current_draft: expect.objectContaining({ name: '本地未保存' }),
  }));
});

test('does not mistake an unavailable status endpoint for a completed job', async () => {
  vi.mocked(aiCreatorApi.get).mockResolvedValue({ ...session, generation_active: true });
  vi.mocked(aiCreatorApi.generation).mockRejectedValue(new TypeError('offline'));
  await dom.render(<AiCreatorModal mode="character" close={vi.fn()} />);
  expect(document.body.textContent).toContain('暂时无法确认后台任务状态');
  expect(document.querySelector<HTMLTextAreaElement>('textarea')?.disabled).toBe(true);
  expect(aiCreatorApi.stream).not.toHaveBeenCalled();
});
