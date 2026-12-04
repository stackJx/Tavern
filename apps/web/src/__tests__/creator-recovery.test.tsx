// @vitest-environment happy-dom
import { act } from 'react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AiCreatorSessionDetail, CreatorJob, CreatorLockableField } from '@tavern/shared';
import { useDom } from './dom-fixture';
import { aiCreatorApi } from '../api/ai-creator';
import { ApiError } from '../api/client';
import AiCreatorModal from '../components/ai-assist/AiCreatorModal';

vi.mock('../api/ai-creator', () => ({ aiCreatorApi: {
  list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(),
  submitJob: vi.fn(), latestJob: vi.fn(), getJob: vi.fn(), cancelJob: vi.fn(), applyJob: vi.fn(),
  generation: vi.fn(), stream: vi.fn(), abort: vi.fn(),
} }));
vi.mock('../components/illustrations/use-art-completion', () => ({ useArtCompletion: () => {} }));
vi.mock('../components/ai-assist/CreatorDraftPanel', () => ({
  CreatorDraftPanel: ({ session, onEdit, busy, artBusy }: { session: AiCreatorSessionDetail; busy: boolean; artBusy: boolean;
    onEdit: (draft: AiCreatorSessionDetail['current_draft'], field: CreatorLockableField) => void }) => <>
    <output aria-label="草案名称">{'name' in session.current_draft ? session.current_draft.name : ''}</output>
    <button aria-label="模拟编辑草案" disabled={busy}
      onClick={() => onEdit({ ...session.current_draft, name: '本地未保存' }, 'name')}>编辑</button>
    <button aria-label="模拟生成草案配图" disabled={busy || artBusy}>配图</button>
  </>,
  draftValid: () => true, fieldLabels: { name: '名称' },
}));
vi.mock('../components/chat/Markdown', () => ({ default: ({ children }: { children: string }) => <p>{children}</p> }));
vi.mock('../lib/actions', () => ({
  reportError: vi.fn(), useAction: () => ({ busy: false, run: async (fn: () => unknown) => {
    try { return await fn(); } catch { /* Production useAction reports failures without an unhandled rejection. */ }
  } }),
}));

const dom = useDom();
const render = (node: ReactNode) => act(async () => { await dom.render(node); });
const click = (label: string) => act(async () => { dom.button(label).click(); });
const session: Extract<AiCreatorSessionDetail, { kind: 'character' }> = {
  id: 'workshop', kind: 'character', title: '草稿', status: 'draft', language: 'zh', target_character_id: null,
  target_lorebook_id: null, owner_user_id: null, draft_art_path: null,
  provider_id: null, model_override: null, with_lorebook: true, locked_fields: [],
  created_at: '2026-12-03T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
  current_draft: { name: '', description: '', personality: '', scenario: '', first_mes: '', lore_entries: [],
    alternate_greetings: [], tags: [], system_prompt: '', post_history_instructions: '' }, turns: [],
};
const job: CreatorJob = {
  id: 'job-one', session_id: session.id, request_id: '11111111-1111-4111-8111-111111111111',
  status: 'running', phase: 'generating', text: '正在创作', reasoning: '', warning: null, error: null,
  result: null, applied: false, base_revision: 'a'.repeat(64), current_revision: 'a'.repeat(64),
  created_at: session.created_at, updated_at: session.updated_at,
};
const completed: CreatorJob = { ...job, status: 'completed', phase: 'done', applied: true,
  result: { draft: { ...session.current_draft, name: '已恢复角色' }, changedFields: ['name'] } };
const recovered: typeof session = { ...session, current_draft: { ...session.current_draft, name: '已恢复角色' }, turns: [
  { id: 'sent-turn', session_id: session.id, seq: 1, role: 'user', content: '请写初稿',
    changed_fields: [], draft_snapshot: null, created_at: session.updated_at },
  { id: 'answer', session_id: session.id, seq: 2, role: 'assistant', content: '后台已经完成角色创作',
    changed_fields: ['name'], draft_snapshot: completed.result!.draft, created_at: session.updated_at },
] };
const getResult = (value: AiCreatorSessionDetail = session) => ({ ...value, generation_active: false });
const composer = () => document.querySelector<HTMLTextAreaElement>('[aria-label="输入共创消息"]')!;
const draftName = () => document.querySelector('[aria-label="草案名称"]')?.textContent;

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  vi.mocked(aiCreatorApi.list).mockResolvedValue([session]);
  vi.mocked(aiCreatorApi.get).mockResolvedValue(getResult());
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(null);
  vi.mocked(aiCreatorApi.submitJob).mockResolvedValue(job);
  vi.mocked(aiCreatorApi.cancelJob).mockResolvedValue({ ...job, status: 'cancelling' });
  vi.mocked(aiCreatorApi.update).mockResolvedValue(session);
});
afterEach(async () => { await render(null); vi.useRealTimers(); sessionStorage.clear(); });

async function send() {
  const field = composer();
  await act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(field, '请写初稿');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('发送共创消息');
}

test('submits an accepted background job and polls completion into the conversation and draft without replay', async () => {
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await send();
  expect(aiCreatorApi.submitJob).toHaveBeenCalledExactlyOnceWith('workshop', expect.objectContaining({
    content: '请写初稿', current_draft: session.current_draft, locked_fields: [], request_id: expect.any(String),
  }));
  expect(composer().disabled).toBe(true);
  expect(composer().value).toBe('');
  expect(document.body.textContent).toContain('后台生成中');
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(completed);
  vi.mocked(aiCreatorApi.get).mockResolvedValue(getResult(recovered));
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(composer().disabled).toBe(false);
  expect(document.body.textContent).toContain('后台已经完成角色创作');
  expect(draftName()).toBe('已恢复角色');
  expect(document.body.textContent).toContain('草案已同步');
  expect(aiCreatorApi.submitJob).toHaveBeenCalledTimes(1);
  expect(aiCreatorApi.stream).not.toHaveBeenCalled();
  expect(aiCreatorApi.generation).not.toHaveBeenCalled();
});

test('rapid submit events while a manual save is pending create only one background job', async () => {
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  await click('模拟编辑草案');
  let finishSave!: (value: typeof session) => void;
  const saving = new Promise<typeof session>((resolve) => { finishSave = resolve; });
  vi.mocked(aiCreatorApi.update).mockReturnValueOnce(saving);
  await act(async () => {
    const field = composer();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(field, '请写初稿');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const form = composer().closest('form')!;
  await act(async () => {
    // All events share a render so the immediate ref guard, not only a disabled button, must prevent reentry.
    for (let count = 0; count < 3; count++) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(aiCreatorApi.update).toHaveBeenCalledTimes(1);
  expect(aiCreatorApi.submitJob).not.toHaveBeenCalled();
  expect(composer().disabled).toBe(true);
  expect(dom.button('发送共创消息').disabled).toBe(true);
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await act(async () => {
    finishSave({ ...session, current_draft: { ...session.current_draft, name: '本地未保存' } });
    await saving;
  });
  expect(aiCreatorApi.update).toHaveBeenCalledTimes(1);
  expect(aiCreatorApi.submitJob).toHaveBeenCalledExactlyOnceWith('workshop', expect.objectContaining({
    content: '请写初稿', current_draft: expect.objectContaining({ name: '本地未保存' }), request_id: expect.any(String),
  }));
  expect(composer().value).toBe('');
});

test('unmounting an active workshop only stops polling and never cancels generation', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  const signal = vi.mocked(aiCreatorApi.latestJob).mock.calls.at(-1)![1]!;
  expect(composer().disabled).toBe(true);
  await render(null);
  expect(signal.aborted).toBe(true);
  expect(aiCreatorApi.cancelJob).not.toHaveBeenCalled();
  expect(aiCreatorApi.abort).not.toHaveBeenCalled();
});

test('reopening an existing character workshop reuses its session and restores the running job', async () => {
  const existing = { ...session, target_character_id: 'existing-character' };
  vi.mocked(aiCreatorApi.list).mockResolvedValue([existing]);
  vi.mocked(aiCreatorApi.get).mockResolvedValue(getResult(existing));
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await render(<AiCreatorModal mode="character" characterId="existing-character" close={vi.fn()} />);
  expect(aiCreatorApi.get).toHaveBeenCalledWith('workshop');
  expect(aiCreatorApi.create).not.toHaveBeenCalled();
  expect(composer().disabled).toBe(true);
  expect(dom.button('停止后台任务').disabled).toBe(false);
  expect(document.body.textContent).toContain('后台生成中');
  expect(aiCreatorApi.submitJob).not.toHaveBeenCalled();
});

test('stops only on explicit request and shows cancelling until a terminal poll', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, status: 'cancelling' });
  await click('停止后台任务');
  expect(aiCreatorApi.cancelJob).toHaveBeenCalledExactlyOnceWith('workshop', job.id);
  expect(dom.button('停止后台任务').disabled).toBe(true);
  expect(composer().disabled).toBe(true);
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, status: 'cancelled' });
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(composer().disabled).toBe(false);
  expect(document.body.textContent).toContain('已停止');
  expect(aiCreatorApi.abort).not.toHaveBeenCalled();
});

test('allows manual edits while active, prevents image work, and preserves unsaved revisions during result sync', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  expect(dom.button('模拟编辑草案').disabled).toBe(false);
  expect(dom.button('模拟生成草案配图').disabled).toBe(true);
  await click('模拟编辑草案');
  expect(draftName()).toBe('本地未保存');
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(completed);
  vi.mocked(aiCreatorApi.get).mockResolvedValue(getResult(recovered));
  await click('刷新任务状态');
  expect(document.body.textContent).toContain('后台已经完成角色创作');
  expect(document.body.textContent).toContain('保留你的未保存修改');
  expect(draftName()).toBe('本地未保存');
  await click('保存草稿');
  expect(aiCreatorApi.update).toHaveBeenLastCalledWith('workshop', expect.objectContaining({
    current_draft: expect.objectContaining({ name: '本地未保存' }),
  }));
});

test('preserves an edit autosaved while a stale terminal hydration request is in flight', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  await click('模拟编辑草案');
  let hydrate!: (value: ReturnType<typeof getResult>) => void;
  const hydration = new Promise<ReturnType<typeof getResult>>((resolve) => { hydrate = resolve; });
  vi.mocked(aiCreatorApi.get).mockReturnValueOnce(hydration);
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(completed);
  await click('刷新任务状态');
  expect(composer().disabled).toBe(true);
  expect(draftName()).toBe('本地未保存');
  // GET captured the server draft before the debounced manual save, but arrives after that save succeeds.
  await act(() => vi.advanceTimersByTimeAsync(450));
  expect(aiCreatorApi.update).toHaveBeenCalledWith('workshop', expect.objectContaining({
    current_draft: expect.objectContaining({ name: '本地未保存' }),
  }));
  await act(async () => { hydrate(getResult(recovered)); await hydration; });
  expect(draftName()).toBe('本地未保存');
  expect(document.body.textContent).toContain('后台已经完成角色创作');
});

test('does not mistake unavailable initial status for completion or permit another send', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockRejectedValue(new TypeError('offline'));
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  expect(document.body.textContent).toContain('暂时无法查询任务');
  expect(composer().disabled).toBe(true);
  expect(aiCreatorApi.submitJob).not.toHaveBeenCalled();
});

test('retains the active state through status network failure and recovers after the 5-second backoff', async () => {
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(job);
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  // Refresh starts a new polling effect under fake timers.
  vi.mocked(aiCreatorApi.latestJob).mockRejectedValueOnce(new TypeError('offline'));
  await click('刷新任务状态');
  expect(composer().disabled).toBe(true);
  expect(document.body.textContent).toContain('后台生成中');
  expect(document.body.textContent).toContain('暂时无法查询任务');
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(completed);
  vi.mocked(aiCreatorApi.get).mockResolvedValue(getResult(recovered));
  await act(() => vi.advanceTimersByTimeAsync(4999));
  expect(composer().disabled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(composer().disabled).toBe(false);
  expect(draftName()).toBe('已恢复角色');
  expect(aiCreatorApi.submitJob).not.toHaveBeenCalled();
});

test('restores ambiguous acceptance after reopen and only explicitly retries the exact original payload', async () => {
  vi.mocked(aiCreatorApi.submitJob).mockRejectedValueOnce(new TypeError('Load failed'));
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  await send();
  const original = vi.mocked(aiCreatorApi.submitJob).mock.calls[0]![1];
  expect(composer().disabled).toBe(true);
  expect(dom.button('重试确认提交')).toBeTruthy();
  await render(null);
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(aiCreatorApi.submitJob).toHaveBeenCalledTimes(1);
  expect(composer().disabled).toBe(true);
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, request_id: original.request_id });
  vi.mocked(aiCreatorApi.submitJob).mockResolvedValue({ ...job, request_id: original.request_id });
  await click('重试确认提交');
  expect(aiCreatorApi.submitJob).toHaveBeenCalledTimes(2);
  expect(vi.mocked(aiCreatorApi.submitJob).mock.calls[1]).toEqual(['workshop', original]);
  expect(sessionStorage.getItem('tavern:creator-submit:workshop')).toBeNull();
});

test('polling acknowledges an ambiguous accepted request and clears its original composer text without a repeat POST', async () => {
  vi.mocked(aiCreatorApi.submitJob).mockRejectedValueOnce(new TypeError('acceptance response lost'));
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  await send();
  const original = vi.mocked(aiCreatorApi.submitJob).mock.calls[0]![1];
  expect(composer().value).toBe('请写初稿');
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, request_id: original.request_id });
  await click('刷新任务状态');
  expect(composer().value).toBe('');
  expect(composer().disabled).toBe(true);
  expect(sessionStorage.getItem('tavern:creator-submit:workshop')).toBeNull();
  expect(aiCreatorApi.submitJob).toHaveBeenCalledTimes(1);
});

test.each([
  ['failed', '失败'], ['interrupted', '服务重启，任务已中断'],
] as const)('renders terminal %s with its error and never automatically resubmits', async (status, label) => {
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue({ ...job, status,
    error: { code: 'GENERATION_STOPPED', message: '模型执行未成功，请检查接入后手动发起新任务' } });
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  expect(document.body.textContent).toContain(label);
  expect(document.body.textContent).toContain('模型执行未成功');
  expect(composer().disabled).toBe(false);
  expect(aiCreatorApi.submitJob).not.toHaveBeenCalled();
});

test('conflict candidate requires confirmation, saves local changes, and applies using a freshly fetched revision', async () => {
  const conflict: CreatorJob = { ...completed, status: 'conflict', applied: false };
  const fresh = { ...conflict, current_revision: 'b'.repeat(64) };
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(conflict);
  vi.mocked(aiCreatorApi.getJob).mockResolvedValue(fresh);
  vi.mocked(aiCreatorApi.applyJob).mockResolvedValue(completed);
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  vi.useFakeTimers();
  expect(document.body.textContent).toContain('后台没有覆盖你的修改');
  await click('模拟编辑草案');
  await click('使用候选草案');
  expect(aiCreatorApi.applyJob).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('使用后台候选草案？');
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(completed);
  vi.mocked(aiCreatorApi.get).mockResolvedValue(getResult(recovered));
  await click('确认使用候选草案');
  expect(aiCreatorApi.update).toHaveBeenCalledWith('workshop', expect.objectContaining({
    current_draft: expect.objectContaining({ name: '本地未保存' }),
  }));
  expect(aiCreatorApi.getJob).toHaveBeenCalledExactlyOnceWith('workshop', job.id);
  expect(aiCreatorApi.applyJob).toHaveBeenCalledExactlyOnceWith('workshop', job.id, fresh.current_revision);
  expect(vi.mocked(aiCreatorApi.update).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(aiCreatorApi.getJob).mock.invocationCallOrder[0]!);
  expect(vi.mocked(aiCreatorApi.getJob).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(aiCreatorApi.applyJob).mock.invocationCallOrder[0]!);
  expect(draftName()).toBe('已恢复角色');
});

test('a candidate CAS conflict refreshes status without silently retrying apply', async () => {
  const conflict: CreatorJob = { ...completed, status: 'conflict', applied: false };
  vi.mocked(aiCreatorApi.latestJob).mockResolvedValue(conflict);
  vi.mocked(aiCreatorApi.getJob).mockResolvedValue(conflict);
  vi.mocked(aiCreatorApi.applyJob).mockRejectedValue(new ApiError('草案已被其他页面修改', 'CREATOR_REVISION_CONFLICT', 409));
  await render(<AiCreatorModal mode="character" close={vi.fn()} />);
  await click('使用候选草案');
  const previousReads = vi.mocked(aiCreatorApi.latestJob).mock.calls.length;
  await click('确认使用候选草案');
  expect(aiCreatorApi.applyJob).toHaveBeenCalledTimes(1);
  expect(vi.mocked(aiCreatorApi.latestJob).mock.calls.length).toBeGreaterThan(previousReads);
  expect(draftName()).toBe('');
});
