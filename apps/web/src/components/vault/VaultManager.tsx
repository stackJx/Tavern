import type { VaultEntry } from '@tavern/shared';
import { Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { vaultApi } from '../../api/vault';
import { useAction } from '../../lib/actions';
import { optionsFrom } from '../../lib/options';
import { Field } from '../Field';
import { Badge, Button, ConfirmDialog, Input, Select, Skeleton } from '../ui';
import VaultEditor, { kindLabels, scopeLabels } from './VaultEditor';

export default function VaultManager({ characterId }: { characterId: string }) {
  const [entries, setEntries] = useState<VaultEntry[]>();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<VaultEntry['kind'] | ''>('');
  const [version, refresh] = useState(0);
  const [failed, setFailed] = useState(false);
  const [editor, setEditor] = useState<VaultEntry | 'new'>();
  const [deleting, setDeleting] = useState<VaultEntry>();
  const { run, busy } = useAction();
  const reload = () => refresh((value) => value + 1);
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void vaultApi.list({ characterId, q: query.trim(), kind: kind || undefined }, abort.signal)
        .then((data) => { if (!abort.signal.aborted) { setEntries(data); setFailed(false); } })
        .catch(() => { if (!abort.signal.aborted) setFailed(true); });
    }, 160);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [characterId, query, kind, version]);
  return <div className="stack">
    <div className="field-grid single-phone">
      <Field label="搜索回忆">{(id) => <Input id={id} value={query} onChange={(event) => setQuery(event.target.value)} />}</Field>
      <Field label="筛选回忆类型">{(id) => <Select id={id} label="筛选回忆类型" value={kind}
        options={[{ value: '', label: '全部类型' }, ...optionsFrom(kindLabels)]} onChange={setKind} />}</Field>
    </div>
    <Button onClick={() => setEditor('new')}><Plus />新建回忆</Button>
    {failed ? <Button onClick={reload}>重试加载回忆</Button> : !entries ? <Skeleton lines={2} />
      : entries.length === 0 ? <p className="muted">暂无匹配回忆。</p> : entries.map((entry) => <article className="panel stack vault-entry" key={entry.id}>
        <div className="toolbar"><strong className="break-text">{entry.title}</strong><Badge>{kindLabels[entry.kind]}</Badge><Badge>{scopeLabels[entry.scope]}</Badge></div>
        <p className="vault-excerpt muted break-text">{entry.content}</p>
        <div className="toolbar">
          <Button size="icon" variant="ghost" disabled={busy} aria-label={entry.pinned ? '取消置顶' : '置顶回忆'} aria-pressed={entry.pinned}
            onClick={() => void run(async () => { await vaultApi.update(entry.id, { pinned: !entry.pinned }); reload(); })}><Star fill={entry.pinned ? 'currentColor' : 'none'} /></Button>
          <Button size="icon" variant="ghost" aria-label="编辑回忆" onClick={() => setEditor(entry)}><Pencil /></Button>
          <Button size="icon" variant="ghost" aria-label="删除回忆" onClick={() => setDeleting(entry)}><Trash2 /></Button>
        </div>
      </article>)}
    {editor && <VaultEditor title={editor === 'new' ? '新建长期回忆' : '编辑长期回忆'} initial={editor === 'new' ? { character_id: characterId } : editor}
      entryId={editor === 'new' ? undefined : editor.id} close={() => setEditor(undefined)} saved={reload} />}
    <ConfirmDialog confirm={deleting && {
      title: '删除长期回忆？', description: deleting.title, action: async () => { await vaultApi.remove(deleting.id); reload(); },
    }} onClose={() => setDeleting(undefined)} />
  </div>;
}
