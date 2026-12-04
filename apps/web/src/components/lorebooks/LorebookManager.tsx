import { useArtCompletion } from '../illustrations/use-art-completion';
import { ArrowLeft, BookOpenText, Download, Ellipsis, ImagePlus, Plus, Save, Sparkles, Trash2, Upload } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { Lorebook, LorebookWithEntries } from '@tavern/shared';
import type { LorebookListItem } from '../../api/lorebooks';
import { lorebooksApi } from '../../api/lorebooks';
import { downloadFile, useAction } from '../../lib/actions';
import { positionLabels } from '../../lib/options';
import { useCatalog } from '../../stores/catalog.store';
import { useUI } from '../../stores/ui.store';
import { Field } from '../Field';
import { FileButton } from '../FileButton';
import { ViewHeading } from '../ViewHeading';
import { Badge, Button, ConfirmDialog, Dialog, DropdownMenu, EmptyState, Input, Skeleton, Switch, Tabs, Textarea, buttonClass } from '../ui';
import type { Confirm } from '../ui';
import { BatchControls, reportBatchDelete, SelectForBatch, useBatchSelection } from '../ui/BatchManagement';
import { LorebookDeleteDialog } from './LorebookDeleteDialog';
import { EntryEditor } from './EntryEditor';
import { WorldArtPanel } from './WorldArtPanel';
import { TriggerTester } from './TriggerTester';

const ArtGeneratorModal = lazy(() => import('../illustrations/ArtGeneratorModal'));
const AiCreatorModal = lazy(() => import('../ai-assist/AiCreatorModal'));

function BookConfig({ book, setBook, onDelete }: { book: LorebookWithEntries; setBook: (book: LorebookWithEntries) => void; onDelete: () => void }) {
  const [draft, setDraft] = useState(book);
  const refresh = useCatalog((state) => state.refresh);
  const { busy, run } = useAction();
  const update = (values: Partial<Lorebook>) => setDraft((before) => ({ ...before, ...values }));
  return <form className="panel stack" onSubmit={(event) => {
    event.preventDefault();
    if (!draft.name.trim()) return;
    void run(async () => {
      setBook(await lorebooksApi.update(book.id, draft));
      await refresh('lorebooks');
    }, '世界书已保存');
  }}>
    <div className="field-grid single-phone">
      <Field label="世界书名称">{(id) => <Input id={id} required value={draft.name} onChange={(event) => update({ name: event.target.value })} />}</Field>
      <div className="toolbar"><Switch label="全局启用" checked={draft.is_global} onChange={(checked) => update({ is_global: checked })} />
        <Switch label="递归扫描" checked={draft.recursive_scanning} onChange={(checked) => update({ recursive_scanning: checked })} /></div>
    </div>
    <Field label="描述">{(id) => <Textarea id={id} rows={2} value={draft.description} onChange={(event) => update({ description: event.target.value })} />}</Field>
    <div className="field-grid">
      {([['scan_depth', '扫描深度'], ['token_budget', 'Token 预算'], ...(draft.recursive_scanning ? [['max_recursion_steps', '最大递归轮次']] : [])] as ['scan_depth' | 'token_budget' | 'max_recursion_steps', string][]).map(([field, label]) =>
        <Field label={label} key={field}>{(id) => <Input id={id} type="number" required min={0} value={draft[field]}
          onChange={(event) => update({ [field]: event.target.value === '' ? '' : Number(event.target.value) })} />}</Field>)}
    </div>
    <div className="toolbar">
      <Button variant="primary" type="submit" loading={busy}><Save />保存世界书</Button>
      <a className={buttonClass({ size: 'sm' })} href={lorebooksApi.exportUrl(book.id)} download><Download size={17} />导出 JSON</a>
      <Button variant="ghost" onClick={onDelete}><Trash2 />删除世界书</Button>
    </div>
  </form>;
}

function BookWorkspace({ initial, close }: { initial: LorebookWithEntries; close: () => void }) {
  const [book, setBook] = useState(initial);
  useEffect(() => { setBook(initial); }, [initial]);
  const [selected, setSelected] = useState('');
  const [ai, setAi] = useState(false);
  const [deleteBook, setDeleteBook] = useState(false);
  const batch = useBatchSelection(book.entries.map(({ id }) => id));
  const [confirm, setConfirm] = useState<Confirm>();
  const refresh = useCatalog((state) => state.refresh);
  const { busy, run } = useAction();
  const entry = book.entries.find((item) => item.id === selected) ?? book.entries[0];
  async function reload() {
    setBook(await lorebooksApi.get(book.id));
    await refresh('lorebooks');
  }
  const createEntry = () => void run(async () => {
    const created = await lorebooksApi.addEntry(book.id, { name: '新条目' });
    setSelected(created.id);
    await reload();
  }, '条目已添加');
  return <div className="stack lore-workspace">
    <div className="toolbar justify-between">
      <Button className="mobile-only" variant="ghost" onClick={close}><ArrowLeft />返回世界书</Button>
      <h2 className="workspace-title">{book.name}</h2>
    </div>
    <WorldArtPanel book={book} onUpdated={setBook} />
    <BookConfig book={book} setBook={setBook} onDelete={() => setDeleteBook(true)} />
    {deleteBook && <LorebookDeleteDialog book={book} onClose={() => setDeleteBook(false)} onDeleted={async () => {
      await refresh('lorebooks', 'characters', 'chats');
      close();
    }} />}
    <Tabs label="世界书工作区" tabs={[
      { id: 'entries', label: '条目管理', content: <div className="entry-grid">
        <div className="panel entry-list stack">
          <Button onClick={createEntry} loading={busy}><Plus />新增条目</Button>
          <Button onClick={() => setAi(true)}><Sparkles />AI 扩写词条</Button>
          {!!book.entries.length && <Button variant="ghost" aria-pressed={batch.enabled} onClick={batch.toggle}>批量管理词条</Button>}
          {book.entries.map((row) => <div className={'entry-row' + (row.id === entry?.id ? ' current' : '')} key={row.id}>
            {batch.enabled && <SelectForBatch label={row.name || row.comment || String(row.uid)} selected={batch.ids.includes(row.id)} onChange={() => batch.select(row.id)} />}
            <Button variant="ghost" className="entry-choose"  aria-current={row.id === entry?.id ? 'true' : undefined} onClick={() => setSelected(row.id)}>
              <span className="entry-name">{row.name || row.comment || `条目 ${row.uid}`}</span>
              <span className="toolbar">
                <Badge variant="info">{positionLabels[row.position]}</Badge>{row.constant && <Badge variant="accent">常驻</Badge>}
                <span className="mono muted text-xs">{row.insertion_order} / {row.priority}</span>
              </span>
            </Button>
            {!batch.enabled && <div className="entry-quick-actions"><Switch label="启用" checked={row.enabled} disabled={busy} onChange={(checked) => void run(async () => {
              const updated = await lorebooksApi.updateEntry(book.id, row.id, { enabled: checked });
              setBook((book) => ({ ...book, entries: book.entries.map((entry) => entry.id === updated.id ? updated : entry) }));
            })} />
              <Button size="icon" variant="ghost" aria-label={'删除条目 ' + (row.name || row.comment || row.uid)} onClick={() => setConfirm({
                title: '删除条目？', description: `「${row.name || row.comment || '未命名条目'}」及其插画将被永久删除。`,
                action: async () => { await lorebooksApi.removeEntry(book.id, row.id); await reload(); },
              })}><Trash2 /></Button></div>}
          </div>)}
          <BatchControls selection={batch} onDelete={(ids) => setConfirm({
            title: '批量删除条目？', description: `将永久删除 ${ids.length} 条词条及其插画。`,
            action: async () => { reportBatchDelete(await lorebooksApi.batchDeleteEntries(book.id, ids)); await reload(); batch.clear(); },
          })} />
        </div>
        {entry ? <EntryEditor key={entry.id} entry={entry} onSaved={reload} onRemove={setConfirm} />
          : <EmptyState icon={<BookOpenText />} title="还没有条目" description="添加关键词和正文，让世界设定在对话中出现。" action={<Button onClick={createEntry}>新增条目</Button>} />}
      </div> },
      { id: 'tester', label: '触发测试器', content: <TriggerTester id={book.id} /> },
    ]} />
    {ai && <Suspense fallback={null}><AiCreatorModal mode="lorebook" bookId={book.id} onImport={reload} close={() => setAi(false)} /></Suspense>}
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </div>;
}

export default function LorebookManager({ id }: { id: string }) {
  const lorebooks = useCatalog((s) => s.lorebooks);
  const refresh = useCatalog.getState().refresh;
  const navigate = useUI((state) => state.navigate);
  const [book, setBook] = useState<LorebookWithEntries>();
  const [drawing, setDrawing] = useState<LorebookWithEntries>();
  const [deleting, setDeleting] = useState<LorebookListItem>();
  const [deletingBatch, setDeletingBatch] = useState<string[]>();
  const batch = useBatchSelection(lorebooks?.map(({ id }) => id) ?? []);
  const afterDelete = async (ids: string[]) => {
    await refresh('lorebooks', 'characters', 'chats');
    if (ids.includes(id)) navigate('lorebooks', '', true);
  };
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useArtCompletion('world_art',id,async alive=>{
    const book=await lorebooksApi.get(id); if(alive()) setBook(book);
  });
  const [create, setCreate] = useState(false);
  const [name, setName] = useState('');
  const useRequest = useAction();
  useEffect(() => {
    if (!id) return;
    let live = true;
    setError('');
    void lorebooksApi.get(id).then((value) => { if (live) setBook(value); }).catch((error: unknown) => {
      if (live) setError(error instanceof Error ? error.message : '无法读取世界书');
    });
    return () => { live = false; };
  }, [id, retry]);

  return <div className="view-scroll">
    <div className="view-container">
      <ViewHeading title="世界书" description="用关键词触发地点、人物或设定，并控制它们进入 Prompt 的位置。" />
      <div className={'lore-split' + (id ? ' show-detail' : '')}>
        <aside className="panel stack lore-list" aria-label="世界书列表">
          <div className="toolbar">
            <Button variant="primary" onClick={() => { setName(''); setCreate(true); }}><Plus />新建世界书</Button>
            <FileButton accept=".json" disabled={useRequest.busy} onFile={(file) => void useRequest.run(async () => {
              const result = await lorebooksApi.import(file);
              setBook(result);
              await refresh('lorebooks');
              navigate('lorebooks', result.id);
            }, '世界书已导入')}><Upload />导入 JSON</FileButton>
            {!!lorebooks?.length && <Button variant="ghost" size="sm" aria-pressed={batch.enabled} onClick={batch.toggle}>批量管理</Button>}
          </div>
          {!lorebooks ? <Skeleton /> : lorebooks.length ? <div className="stack">
            {lorebooks.map((entry) => <div key={entry.id} className={'management-record' + (batch.enabled ? ' managing' : '')}>
              {batch.enabled && <SelectForBatch label={entry.name} selected={batch.ids.includes(entry.id)} onChange={() => batch.select(entry.id)} />}
              <Button className="record-button" variant={id === entry.id ? 'secondary' : 'ghost'}
                aria-current={id === entry.id ? 'true' : undefined} onClick={() => { setError(''); navigate('lorebooks', entry.id); }}>
                <strong>{entry.name}</strong>
                <span className="toolbar"><Badge>{entry.entry_count} 条</Badge>{entry.is_global && <Badge variant="accent">全局</Badge>}
                  {entry.is_embedded && <Badge variant="info">角色内嵌</Badge>}</span>
              </Button>
              {!batch.enabled && <DropdownMenu trigger={<Button variant="ghost" size="icon" aria-label={entry.name + '的世界书操作'}><Ellipsis /></Button>} items={[
                { label: 'AI 世界生图', icon: <ImagePlus size={16} />, select: () => void useRequest.run(async () => {
                  setDrawing(await lorebooksApi.get(entry.id));
                }) },
                { label: '导出 JSON', icon: <Download size={16} />, select: () => downloadFile(lorebooksApi.exportUrl(entry.id)) },
                { label: '删除世界书', icon: <Trash2 size={16} />, danger: true, select: () => setDeleting(entry) },
              ]} />}
            </div>)}
          </div> : <p className="muted text-sm">暂无世界书。</p>}
          <BatchControls selection={batch} onDelete={setDeletingBatch} />
        </aside>
        <div className="lore-main">
          {!id ? <EmptyState icon={<BookOpenText />} title={lorebooks?.length ? '选择一本世界书' : '添加第一本世界书'}
            action={lorebooks?.[0] ? <Button onClick={() => navigate('lorebooks', lorebooks[0].id)}>打开世界书</Button>
              : <Button onClick={() => setCreate(true)}>新建世界书</Button>} />
            : error ? <div className="panel stack"><p role="alert">{error}</p><div className="toolbar"><Button onClick={() => navigate('lorebooks')}>返回列表</Button><Button onClick={() => setRetry((i) => i + 1)}>重试</Button></div></div>
              : book?.id === id ? <BookWorkspace key={id} initial={book} close={() => navigate('lorebooks')} /> : <Skeleton lines={7} />}
        </div>
      </div>
    </div>
    {drawing && <Suspense fallback={null}><ArtGeneratorModal mode="world" id={drawing.id} entries={drawing.entries}
      onGenerated={(result) => { if (id === result.id) setBook(result); }} close={() => setDrawing(undefined)} /></Suspense>}
    {deleting && <LorebookDeleteDialog book={deleting} onClose={() => setDeleting(undefined)} onDeleted={() => afterDelete([deleting.id])} />}
    <ConfirmDialog confirm={deletingBatch && {
      title: '批量删除世界书？', description: `将永久删除 ${deletingBatch.length} 本世界书及其词条和图片，引用的场景背景将清空。`,
      action: async () => {
        const result = await lorebooksApi.batchDelete(deletingBatch);
        reportBatchDelete(result);
        await afterDelete(result.deleted_ids);
        batch.clear();
      },
    }} onClose={() => setDeletingBatch(undefined)} />
    <Dialog open={create} onOpenChange={setCreate} title="新建世界书">
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        void useRequest.run(async () => {
          const created = await lorebooksApi.create({ name: name.trim() });
          setBook(created);
          await refresh('lorebooks');
          setCreate(false);
          navigate('lorebooks', created.id);
        }, '世界书已创建');
      }}>
        <Field label="世界书名称">{(id) => <Input id={id} autoFocus required value={name} onChange={(event) => setName(event.target.value)} />}</Field>
        <div className="toolbar justify-end"><Button onClick={() => setCreate(false)}>取消</Button><Button variant="primary" type="submit" loading={useRequest.busy}>创建</Button></div>
      </form>
    </Dialog>
  </div>;
}
