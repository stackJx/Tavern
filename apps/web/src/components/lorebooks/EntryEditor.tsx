import { tokenCounter } from '@tavern/shared/token-counter';
import type { LoreEntry } from '@tavern/shared';
import { ImagePlus, ImageUp, Save, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { lorebooksApi } from '../../api/lorebooks';
import { useAction } from '../../lib/actions';
import { logicLabels, optionsFrom, positionLabels, roleLabels } from '../../lib/options';
import { FileButton } from '../FileButton';
import ArtGeneratorModal from '../illustrations/ArtGeneratorModal';
import { ArtLightbox, ArtThumbnail } from '../illustrations/ArtPreview';
import { worldImageForm, worldImageTypes } from './WorldArtPanel';
import { Field } from '../Field';
import { Badge, Button, Collapsible, Input, Select, Switch, TagInput, Textarea } from '../ui';
import type { Confirm } from '../ui';

const flags = {
  enabled: '启用条目', constant: '常驻触发', selective: '启用次关键词',
  use_regex: '正则匹配', case_sensitive: '区分大小写',
  exclude_recursion: '排除递归触发', prevent_recursion: '阻止后续递归',
} as const;

export function EntryEditor({ entry, onSaved, onRemove }: {
  entry: LoreEntry; onSaved: () => Promise<void>; onRemove: (confirm: Confirm) => void;
}) {
  const [draft, setDraft] = useState(entry);
  const [drawing, setDrawing] = useState(false);
  const [preview, setPreview] = useState(false);
  useEffect(() => { setDraft((value) => ({ ...value, enabled: entry.enabled })); }, [entry.enabled]);
  const { busy, run } = useAction();
  const update = (fields: Partial<LoreEntry>) => setDraft((state) => ({ ...state, ...fields }));
  const toggle = (name: keyof typeof flags) => <Switch key={name} label={flags[name]} checked={draft[name]} onChange={(value) => update({ [name]: value })} />;
  const integer = (name: 'insertion_order' | 'priority' | 'depth', label: string, min?: number) => (
    <Field label={label}>{(id) => <Input id={id} type="number" step={1} min={min} required value={draft[name]}
      onChange={(event) => update({ [name]: event.target.value === '' ? '' : Number(event.target.value) })} />}</Field>
  );
  return <form className="stack" onSubmit={(event) => {
    event.preventDefault();
    void run(async () => { setDraft(await lorebooksApi.updateEntry(entry.lorebook_id, entry.id, draft)); await onSaved(); }, '条目已保存');
  }}>
    <div className="panel stack">
      <Field label="条目名称">{(id) => <Input id={id} value={draft.name} onChange={(event) => update({ name: event.target.value })} />}</Field>
      <Field label="触发关键词">{(id) => <TagInput id={id} label="触发关键词" value={draft.keys} onChange={(value) => update({ keys: value })} />}</Field>
      <div className="toolbar justify-between">
        <h3>设定正文</h3><Badge className="mono">~{tokenCounter.countText(draft.content)} tok</Badge>
      </div>
      <Textarea aria-label="设定正文" rows={7} value={draft.content} onChange={(event) => update({ content: event.target.value })} />
      {toggle('enabled')}
    </div>
    <section className="panel stack">
      <h3>词条插画</h3>
      {entry.image_path && <ArtThumbnail path={entry.image_path} title={entry.name || '词条插画'} cover onView={() => setPreview(true)} />}
      <div className="toolbar">
        <Button onClick={() => setDrawing(true)}><ImagePlus />AI 生成词条插画</Button>
        <FileButton accept={worldImageTypes} disabled={busy} onFile={(file) => void run(async () => {
          await lorebooksApi.uploadArt(entry.lorebook_id, worldImageForm(file, 'entry', entry.id));
          await onSaved();
        }, '词条插画已上传')}><ImageUp />上传插画</FileButton>
        {entry.image_path && <Button size="icon" variant="ghost" aria-label="删除词条插画" onClick={() => onRemove({
          title: '删除词条插画？', description: '该图片和关联的会话背景引用将被移除。',
          action: async () => { await lorebooksApi.deleteArt(entry.lorebook_id, { target: 'entry', entry_id: entry.id }); await onSaved(); },
        })}><Trash2 /></Button>}
      </div>
    </section>
    {drawing && <ArtGeneratorModal mode="world" id={entry.lorebook_id} target="entry" entryId={entry.id}
      onGenerated={onSaved} close={() => setDrawing(false)} />}
    <ArtLightbox image={preview && entry.image_path ? { path: entry.image_path, title: entry.name || '词条插画' } : undefined}
      close={() => setPreview(false)} />
    <Collapsible label="高级触发与注入规则" className="simple-advanced">
      <div className="stack">
        <Field label="备注">{(id) => <Input id={id} value={draft.comment} onChange={(event) => update({ comment: event.target.value })} />}</Field>
        <Field label="次关键词">{(id) => <TagInput id={id} label="次关键词" value={draft.secondary_keys} onChange={(value) => update({ secondary_keys: value })} />}</Field>
        <Field label="次关键词逻辑">{(id) => <Select label="次关键词逻辑" id={id} value={draft.selective_logic} options={optionsFrom(logicLabels)}
          onChange={(value) => update({ selective_logic: value })} disabled={!draft.selective} />}</Field>
        <div className="field-grid single-phone">{(['constant', 'selective', 'use_regex', 'case_sensitive'] as const).map(toggle)}</div>
        <div className="field-grid">
          <Field label="注入位置">{(id) => <Select label="注入位置" id={id} value={draft.position} options={optionsFrom(positionLabels)}
            onChange={(value) => update({ position: value })} />}</Field>
          <Field label="消息角色">{(id) => <Select label="消息角色" id={id} value={draft.role} options={optionsFrom(roleLabels)}
            onChange={(value) => update({ role: value })} />}</Field>
          {draft.position === 'at_depth' && integer('depth', '注入深度', 0)}
          {integer('insertion_order', '插入顺序')}
          {integer('priority', '预算优先级')}
        </div>
        <div className="field-grid single-phone">{toggle('exclude_recursion')}{toggle('prevent_recursion')}</div>
      </div>
    </Collapsible>
    <div className="toolbar justify-end"><Button variant="ghost" onClick={() => onRemove({
      title: '删除条目？', description: `「${entry.name || entry.comment || '未命名条目'}」及其插画将被永久删除。`, action: async () => {
        await lorebooksApi.removeEntry(entry.lorebook_id, entry.id);
        await onSaved();
      },
    })}><Trash2 />删除条目</Button><Button type="submit" variant="primary" loading={busy}><Save />保存条目</Button></div>
  </form>;
}
