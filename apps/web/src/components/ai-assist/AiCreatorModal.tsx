import { useArtCompletion } from '../illustrations/use-art-completion';
import type { AiCreatorSession, AiCreatorSessionDetail, AiCreatorTurn, CreatorLockableField } from '@tavern/shared';
import { FolderOpen, History, Plus, Send, Sparkles, Square, Trash2 } from 'lucide-react';
import { Tabs as RadixTabs } from 'radix-ui';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { aiCreatorApi } from '../../api/ai-creator';
import { ApiError } from '../../api/client';
import { reportError, useAction } from '../../lib/actions';
import { startChat } from '../../lib/start-chat';
import { useCatalog } from '../../stores/catalog.store';
import { Field } from '../Field';
import { Badge, Button, Collapsible, ConfirmDialog, Dialog, Input, Select, Skeleton, Switch, Textarea } from '../ui';
import { CreatorDraftPanel, draftValid, fieldLabels } from './CreatorDraftPanel';

const Markdown = lazy(() => import('../chat/Markdown'));
type Props = { close: () => void } & (
  | { mode: 'character'; characterId?: string; onApply?: () => void }
  | { mode: 'lorebook'; bookId: string; onImport: () => Promise<void> }
);
type LiveTurn = { input: string; text: string; reasoning: string; updating: boolean; started: boolean };
const initialSuggestions = ['生成高质量初稿', '先聊聊角色定位与反差', '先搭世界观再写人设'];
const suggestions = ['重写开场白（单拍+禁抢话）', '删掉 AI 套话，语言更自然', '增加性格反差与可表演细节', '补充 3 条高命中世界书词条'];
const loreSuggestions = ['生成世界观初稿', '拆分过长词条并精炼触发词', '补充 3 条地点与冲突钩子词条'];
const whenUpdated = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const detail = (session: AiCreatorSession, turns: AiCreatorTurn[]): AiCreatorSessionDetail => ({ ...session, turns });
const missingLoreFields = '请先补齐词条名称、关键词和正文，或移除未完成的词条。';

export default function AiCreatorModal(props: Props) {
  const { mode } = props;
  const characterId = mode === 'character' ? props.characterId : undefined;
  const bookId = mode === 'lorebook' ? props.bookId : undefined;
  const providers = useCatalog((state) => state.providers) ?? [];
  const refresh = useCatalog((state) => state.refresh);
  const [recent, setRecent] = useState<AiCreatorSession[]>([]);
  const [session, setSession] = useState<AiCreatorSessionDetail>();
  const [initializing, setInitializing] = useState(true);
  const [initialError, setInitialError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [input, setInput] = useState('');
  const [live, setLive] = useState<LiveTurn>();
  const [recovering, setRecovering] = useState<string>();
  const recoveryTurnId = useRef('');
  const [reasoning, setReasoning] = useState<Record<string, string>>({});
  const [highlights, setHighlights] = useState<CreatorLockableField[]>([]);
  const [unseen, setUnseen] = useState(0);
  const [tab, setTab] = useState('discussion');
  const [warning, setWarning] = useState('');
  const [dirty, setDirty] = useState(false);
  const [manageDrafts, setManageDrafts] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<AiCreatorSession>();
  const working = useRef<AiCreatorSessionDetail>(undefined);
  useArtCompletion('creator_art',session?.id,async alive=>{
    const updated=await aiCreatorApi.get(session!.id);
    if(alive() && working.current?.id===updated.id) adopt({...working.current,draft_art_path:updated.draft_art_path});
  });
  const revision = useRef(0);
  const savedRevision = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const queue = useRef(Promise.resolve());
  const active = useRef<AbortController>(undefined);
  const feed = useRef<HTMLDivElement>(null);
  const tabRef = useRef(tab);
  const action = useAction();
  const stop = useAction();
  const disabled = initializing || action.busy || Boolean(live) || Boolean(recovering);

  function remember(value: AiCreatorSession) {
    setRecent((items) => [value, ...items.filter(({ id }) => id !== value.id)]);
  }
  function adopt(value: AiCreatorSessionDetail) {
    working.current = value;
    setSession(value);
  }
  function choose(value: AiCreatorSessionDetail & { generation_active?: boolean }) {
    adopt(value);
    recoveryTurnId.current = '';
    setRecovering(value.generation_active ? value.id : undefined);
    setInput('');
    setWarning('');
    setHighlights([]);
    setUnseen(0);
    setDirty(false);
    savedRevision.current = revision.current;
    remember(value);
  }
  async function init() {
    const items = await aiCreatorApi.list(mode);
    const previous = characterId ? undefined : items.find((item) => item.status === 'draft'
      && (mode === 'lorebook' ? item.target_lorebook_id === bookId : !item.target_character_id));
    const value = previous ? await aiCreatorApi.get(previous.id)
      : detail(await aiCreatorApi.create({ kind: mode, seed_character_id: characterId, target_lorebook_id: bookId }), []);
    return { items, value };
  }
  const loading = useRef<{ attempt: number; promise: ReturnType<typeof init> }>(undefined);
  useEffect(() => {
    let mounted = true;
    setInitialError(false);
    setInitializing(true);
    if (loading.current?.attempt !== attempt) loading.current = { attempt, promise: init() };
    void loading.current.promise.then(({ items, value }) => {
      if (!mounted) return;
      setRecent(items);
      choose(value);
    }).catch((error) => {
      if (mounted) { setInitialError(true); reportError(error); }
    }).finally(() => { if (mounted) setInitializing(false); });
    return () => { mounted = false; };
  }, [attempt]);
  useEffect(() => () => {
    clearTimeout(pending.current);
    clearTimeout(highlightTimer.current);
    active.current?.abort();
  }, []);
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [live?.text, live?.updating, session?.turns.length, tab]);

  // A failed response does not prove the server job stopped. Reconcile before enabling sends.
  // Poll only status while busy; fetch history once idle. Never replay a generation automatically.
  useEffect(() => {
    if (!recovering) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function reconcile() {
      try {
        const status = await aiCreatorApi.generation(recovering!, controller.signal);
        if (controller.signal.aborted) return;
        if (status.active) {
          setWarning(status.cancelling ? '正在停止后台任务，请稍候…' : '连接已中断，后台仍在处理；正在等待结果，你也可以停止任务。');
        } else {
          const updated = await aiCreatorApi.get(recovering!, controller.signal);
          if (controller.signal.aborted || working.current?.id !== recovering) return;
          // Another tab may have started a new turn between the two reads.
          if (!updated.generation_active) {
            const local = working.current;
            if (!local) return;
            const unsaved = revision.current !== savedRevision.current;
            // A save may itself have received 409. Do not overwrite manual edits during recovery.
            const { title, language, with_lorebook, provider_id, model_override, current_draft, locked_fields } = local;
            adopt(unsaved ? { ...updated, title, language, with_lorebook, provider_id, model_override,
              current_draft, locked_fields } as AiCreatorSessionDetail : updated);
            remember(updated);
            if (recoveryTurnId.current && updated.turns.some(({ id }) => id === recoveryTurnId.current)) setInput('');
            setWarning(unsaved ? '后台任务已结束，已同步对话并保留你的未保存修改；请保存后继续。'
              : '后台任务已结束，已同步最新对话和草案；请查看结果后继续。');
            setRecovering(undefined);
            return;
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 404) {
          setWarning('草稿已不存在，请关闭工坊后重新打开。');
          setRecovering(undefined);
          return;
        }
        setWarning('暂时无法确认后台任务状态，恢复连接后会自动同步；不会重复提交生成。');
      }
      if (!controller.signal.aborted) timer = setTimeout(() => { void reconcile(); }, 2000);
    }
    void reconcile();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [recovering]);

  function persist() {
    clearTimeout(pending.current);
    const saving = queue.current.then(async () => {
      const value = working.current;
      const version = revision.current;
      if (!value || version === savedRevision.current) return;
      if (!draftValid(value)) throw new Error(missingLoreFields);
      const saved = await aiCreatorApi.update(value.id, {
        title: value.title.trim() || (value.kind === 'character' ? '新角色草稿' : '新世界书草稿'), language: value.language, with_lorebook: value.with_lorebook,
        provider_id: value.provider_id, model_override: value.model_override,
        current_draft: value.current_draft, locked_fields: value.locked_fields,
      });
      savedRevision.current = version;
      remember(saved);
      if (revision.current === version) setDirty(false);
    });
    queue.current = saving.catch(() => {});
    return saving;
  }

  function edit(fields: Partial<Pick<AiCreatorSession, 'title' | 'language' | 'with_lorebook' | 'provider_id'
    | 'model_override' | 'current_draft' | 'locked_fields'>>, field?: CreatorLockableField) {
    const value = working.current;
    if (!value || active.current) return;
    adopt({ ...value, ...fields } as AiCreatorSessionDetail);
    if (field) setHighlights((current) => current.filter((key) => key !== field));
    revision.current++;
    setDirty(true);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      if (working.current && draftValid(working.current)) void persist().catch(reportError);
    }, 450);
  }

  function close() {
    // Recovery must not trap an offline user in the modal or attempt to save over an active job.
    if (recovering) { props.close(); return; }
    if (disabled && !initializing) return;
    if (!working.current) { props.close(); return; }
    void action.run(async () => { await persist(); props.close(); });
  }
  function switchSession(id?: string) {
    if (id === working.current?.id) return;
    void action.run(async () => {
      await persist();
      choose(id ? await aiCreatorApi.get(id) : detail(await aiCreatorApi.create({ kind: mode }), []));
    });
  }

  function updateDraft(changedFields: CreatorLockableField[]) {
    if (!changedFields.length) return;
    setHighlights(changedFields);
    if (tabRef.current !== 'draft' && matchMedia('(max-width: 959px)').matches) setUnseen(changedFields.length);
    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlights([]), 6500);
  }

  async function send() {
    const content = input.trim();
    if (!content || disabled || active.current || !working.current) return;
    const controller = new AbortController();
    active.current = controller;
    setInput('');
    setLive({ input: content, text: '', reasoning: '', updating: false, started: false });
    setWarning('');
    let rationale = '';
    let userTurnId = '';
    let submitted = false;
    try {
      await persist();
      const value = working.current;
      submitted = true;
      await aiCreatorApi.stream(value.id, {
        content, current_draft: value.current_draft, locked_fields: value.locked_fields,
        provider_id: value.provider_id, model_override: value.model_override,
      }, controller.signal, (frame) => {
        switch (frame.event) {
          case 'start':
            userTurnId = frame.data.userTurnId;
            setLive((current) => current && { ...current, started: true });
            break;
          case 'reasoning':
            rationale += frame.data.text;
            setLive((current) => current && { ...current, reasoning: rationale });
            break;
          case 'delta':
            setLive((current) => current && { ...current, text: current.text + frame.data.text });
            break;
          case 'draft_updating':
            setLive((current) => current && { ...current, updating: true });
            break;
          case 'draft':
            adopt({ ...working.current!, current_draft: frame.data.draft } as AiCreatorSessionDetail);
            updateDraft(frame.data.changedFields);
            setWarning(frame.data.warning ?? '');
            setLive((current) => current && { ...current, updating: false });
            break;
          case 'done': {
            const { session: saved, turn } = frame.data;
            const result = [...value.turns, {
              id: userTurnId, session_id: value.id, seq: turn.seq - 1, role: 'user' as const, content,
              changed_fields: [], draft_snapshot: null, created_at: turn.created_at,
            }, turn];
            adopt(detail(saved, result));
            remember(saved);
            if (rationale) setReasoning((current) => ({ ...current, [turn.id]: rationale }));
            break;
          }
          case 'error':
            throw new ApiError(frame.data.message, frame.data.code);
        }
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        setInput(content);
        reportError(error);
        if (submitted || (error instanceof ApiError && error.code === 'CREATOR_STREAM_ACTIVE')) {
          recoveryTurnId.current = userTurnId;
          setRecovering(working.current?.id);
          setWarning('连接中断，正在确认后台任务状态…');
        }
      }
    } finally {
      active.current = undefined;
      setLive(undefined);
    }
  }

  function revert(turn: AiCreatorTurn) {
    const value = working.current;
    if (!value) return;
    void action.run(async () => {
      await persist();
      const restored = await aiCreatorApi.revert(value.id, turn.id);
      adopt(detail(restored, value.turns));
      remember(restored);
      setWarning('');
      updateDraft(turn.changed_fields);
    }, '已恢复草案版本');
  }

  function apply() {
    const value = working.current;
    if (!value) return;
    void action.run(async () => {
      await persist();
      const result = await aiCreatorApi.apply(value.id);
      adopt(detail(result.session, value.turns));
      remember(result.session);
      await refresh('characters', 'lorebooks');
      if (result.character) {
        if (!value.target_character_id) await startChat(result.character.id);
        if (props.mode === 'character' && props.characterId === result.character.id) props.onApply?.();
        toast.success(value.target_character_id ? '角色已更新' : '角色已保存');
      } else {
        if (props.mode === 'lorebook') await props.onImport();
        toast.success('已导入选中的词条');
      }
      props.close();
    });
  }

  const sample = session?.kind === 'character' ? session.current_draft : undefined;
  const hasDraft = sample && [sample.name, sample.description, sample.personality, sample.scenario, sample.first_mes].some((item) => item.trim());
  const chips = mode === 'lorebook' ? loreSuggestions : hasDraft ? suggestions : initialSuggestions;
  const valid = session && draftValid(session);
  const title = mode === 'lorebook' ? 'AI 扩写词条' : characterId ? 'AI 多轮打磨' : 'AI 生成角色';
  const reasoningPanel = (text: string) => <Collapsible label="模型思考"><div className="creator-reasoning">{text}</div></Collapsible>;
  const renderMarkdown = (text: string) => <Suspense fallback={<p className="pre-wrap">{text}</p>}><Markdown>{text}</Markdown></Suspense>;

  return <Dialog open title={title} description="多轮共创工坊" onOpenChange={(open) => { if (!open) close(); }} className="creator-dialog"
    footer={session && <>
      <span className="creator-save-status" role="status">{live ? '正在共创' : dirty ? '有未同步修改' : '草稿已同步'}</span>
      <Button disabled={disabled} onClick={() => void action.run(persist, '草稿已保存')}>保存草稿</Button>
      <Button variant="primary" disabled={disabled || !valid} onClick={apply}>
        <Sparkles />{mode === 'lorebook' ? '导入选中词条' : session.target_character_id ? '应用更新到角色' : '保存并开始对话'}
      </Button>
    </>}>
    {initializing ? <div className="creator-placeholder"><Skeleton lines={4} /></div> : initialError ? <div className="creator-placeholder stack">
      <p>无法加载共创草稿。</p><Button onClick={() => setAttempt((value) => value + 1)}>重试</Button>
    </div> : session && <>
      <div className="creator-tools">
        <div className="creator-quick-controls">
          <Button disabled={disabled} onClick={() => switchSession()}><Plus />新建空白共创</Button>
          <Select label="近期草稿" value={session.id} onChange={switchSession} disabled={disabled}
            options={recent.map((item) => ({ value: item.id, label: (item.kind === 'character' && item.current_draft.name || item.title)
              + ' · ' + whenUpdated.format(new Date(item.updated_at)) }))} />
          <Button size="icon" variant="ghost" aria-label="管理草稿" disabled={disabled}
            onClick={() => setManageDrafts(true)}><FolderOpen /></Button>
        </div>
        <Collapsible label="语言与模型">
          <div className="creator-settings">
            <Field label="草稿标题">{(id) => <Input id={id} disabled={disabled} value={session.title} maxLength={300}
              onChange={(event) => edit({ title: event.target.value })} />}</Field>
            <Select label="输出语言" value={session.language} onChange={(language) => edit({ language })} disabled={disabled}
              options={[{ label: '简体中文', value: 'zh' }, { label: 'English', value: 'en' }]} />
            <Select label="生成模型接入" value={session.provider_id ?? ''} disabled={disabled}
              onChange={(provider_id) => edit({ provider_id: provider_id || null, model_override: null })}
              options={[{ value: '', label: '使用默认接入' }, ...providers.map(({ id, name }) => ({ value: id, label: name }))]} />
            <Field label="模型名称（可选）">{(id) => <Input id={id} disabled={disabled} maxLength={300} value={session.model_override ?? ''}
              onChange={(event) => edit({ model_override: event.target.value || null })} />}</Field>
            {mode === 'character' && <Switch label="生成配套世界书" checked={session.with_lorebook} disabled={disabled}
              onChange={(with_lorebook) => edit({ with_lorebook })} />}
          </div>
        </Collapsible>
      </div>
      <RadixTabs.Root className="creator-tabs" value={tab} onValueChange={(value) => {
        tabRef.current = value;
        setTab(value);
        if (value === 'draft') setUnseen(0);
      }}>
        <RadixTabs.List className="ui-tab-list creator-tab-list" aria-label="共创工坊">
          <RadixTabs.Trigger className="ui-tab" value="discussion">对话打磨</RadixTabs.Trigger>
          <RadixTabs.Trigger className="ui-tab" value="draft">实时草案 {unseen > 0 && <Badge variant="accent">{unseen}</Badge>}</RadixTabs.Trigger>
        </RadixTabs.List>
        <div className="creator-columns">
          <RadixTabs.Content value="discussion" forceMount className="creator-column creator-discussion">
            <h2 className="creator-column-title">对话打磨</h2>
            <div className="creator-feed" ref={feed}>
              {!session.turns.length && !live && <div className="creator-intro">
                <span aria-hidden="true"><Sparkles size={22} /></span>
                <h3>{mode === 'lorebook' ? '从一个设定开始' : '从一句角色灵感开始'}</h3>
                <p>{sample?.name ? '可以从已有设定入手，也可以只和 AI 讨论接下来的方向。'
                  : '说说你想写的角色、地点或冲突，也可以先聊构思。'}</p>
              </div>}
              {session.turns.map((turn, index) => <article className={'creator-message creator-' + turn.role} key={turn.id}>
                <strong>{turn.role === 'user' ? '你' : 'AI 助手'}</strong>
                {reasoning[turn.id] && reasoningPanel(reasoning[turn.id])}
                {renderMarkdown(turn.content || '此轮没有可显示的回复。')}
                {!!turn.changed_fields.length && <div className="creator-version">
                  <span>{'已更新：' + turn.changed_fields.map((field) => {
                    if (field !== 'lore_entries' || !turn.draft_snapshot) return fieldLabels[field];
                    const before = session.turns.slice(0, index).findLast(({ draft_snapshot }) => draft_snapshot)?.draft_snapshot;
                    const count = (snapshot: typeof before) => snapshot ? ('entries' in snapshot ? snapshot.entries : snapshot.lore_entries).length : 0;
                    const diff = count(turn.draft_snapshot) - count(before);
                    return fieldLabels[field] + (diff > 0 ? ' (+' + diff + ')' : '');
                  }).join(' · ')}</span>
                  <Button size="sm" disabled={disabled} onClick={() => revert(turn)}><History />恢复到此版</Button>
                </div>}
              </article>)}
              {live && <>
                <article className="creator-message creator-user"><strong>你</strong>{renderMarkdown(live.input)}</article>
                <article className="creator-message creator-assistant"><strong>AI 助手</strong>
                  {live.reasoning && reasoningPanel(live.reasoning)}
                  {live.text && renderMarkdown(live.text)}
                  {live.updating ? <p className="creator-progress" role="status">正在整理草案更新…</p>
                    : !live.text && <p className="muted" role="status">正在构思…</p>}
                </article>
              </>}
              {warning && <p className="creator-warning" role="status">{warning}</p>}
            </div>
            <form className="creator-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
              <div className="creator-chips" aria-label="快捷打磨">
                {chips.map((chip) => <Button key={chip} size="sm" disabled={disabled}
                  onClick={() => setInput(chip)}>{chip}</Button>)}
              </div>
              {!valid && <p className="creator-warning">{missingLoreFields}</p>}
              <div className="creator-compose-row">
                <Textarea aria-label="输入共创消息" rows={2} maxLength={4000} value={input} disabled={disabled}
                  placeholder="输入灵感或想修改的内容…" onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      if (valid) void send();
                    }
                  }} />
                {recovering ? <Button aria-label="停止后台任务" loading={stop.busy}
                  onClick={() => void stop.run(async () => {
                    await aiCreatorApi.abort(session.id);
                    setWarning('正在停止后台任务，请稍候…');
                  })}><Square />停止后台任务</Button>
                  : live ? <Button aria-label="停止生成" loading={stop.busy} disabled={!live.started}
                  onClick={() => void stop.run(() => aiCreatorApi.abort(session.id))}><Square />停止</Button>
                  : <Button type="submit" variant="primary" aria-label="发送共创消息" disabled={disabled || !input.trim() || !valid}><Send />发送</Button>}
              </div>
            </form>
          </RadixTabs.Content>
          <RadixTabs.Content value="draft" forceMount className="creator-column creator-draft">
            <h2 className="creator-column-title">实时草案</h2>
            <div className="creator-draft-scroll"><CreatorDraftPanel key={session.id} session={session} busy={disabled} highlighted={highlights} prepareArt={persist}
              onArtUpdated={(updated) => {
                if (working.current?.id !== updated.id) return;
                adopt({ ...working.current, draft_art_path: updated.draft_art_path });
                remember(updated);
              }}
              onEdit={(current_draft, field) => edit({ current_draft }, field)} onLock={(field) => {
                const locks = working.current!.locked_fields;
                edit({ locked_fields: locks.includes(field) ? locks.filter((key) => key !== field) : [...locks, field] });
              }} /></div>
          </RadixTabs.Content>
        </div>
      </RadixTabs.Root>
      <Dialog open={manageDrafts} onOpenChange={setManageDrafts} title="管理近期草稿">
        <div className="stack">{recent.map((item) => {
          const label = item.kind === 'character' && item.current_draft.name || item.title;
          return <div key={item.id} className="toolbar justify-between">
            <span className="break-text">{label}{item.id === session.id && '（当前）'}</span>
            <Button size="icon" variant="ghost" aria-label={'删除草稿 ' + label} onClick={() => setConfirmDelete(item)}><Trash2 /></Button>
          </div>;
        })}</div>
      </Dialog>
      <ConfirmDialog confirm={confirmDelete && {
        title: '删除共创草稿？', description: `「${confirmDelete.title}」的草案、对话和历史版本将永久删除。已保存的角色和世界书仍可使用。`,
        action: async () => {
          const current = confirmDelete.id === session.id;
          if (current) {
            clearTimeout(pending.current);
            await queue.current;
          }
          await aiCreatorApi.remove(confirmDelete.id);
          setRecent((items) => items.filter(({ id }) => id !== confirmDelete.id));
          if (current) {
            setManageDrafts(false);
            working.current = undefined;
            setSession(undefined);
            setAttempt((value) => value + 1);
          }
        },
      }} onClose={() => setConfirmDelete(undefined)} />
    </>}
  </Dialog>;
}
