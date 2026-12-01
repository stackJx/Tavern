import type { VaultEntryInput } from '@tavern/shared';
import { useState } from 'react';
import { vaultApi } from '../../api/vault';
import { optionsFrom } from '../../lib/options';
import { useAction } from '../../lib/actions';
import { Field } from '../Field';
import { Button, Dialog, Input, Select, Switch, TagInput, Textarea } from '../ui';

export const kindLabels = { episode: '事件', fact: '事实', promise: '约定', relationship: '关系' } as const;
export const scopeLabels = { character: '跨会话通用', chat: '仅当前会话' } as const;

export default function VaultEditor({ initial, entryId, title, close, saved }: {
  initial: Partial<VaultEntryInput> & { character_id: string }; entryId?: string; title: string;
  close: () => void; saved?: () => void;
}) {
  const [draft, setDraft] = useState({ title: '', content: '', kind: 'episode' as const, keywords: [], scope: 'character' as const,
    importance: 3, pinned: false, ...initial });
  const patch = (fields: Partial<typeof draft>) => setDraft((before) => ({ ...before, ...fields }));
  const { run, busy } = useAction();
  return <Dialog open title={title} onOpenChange={(open) => { if (!open && !busy) close(); }} className="phase5-dialog vault-editor">
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      event.stopPropagation();
      if (busy || !draft.title.trim() || !draft.content.trim()) return;
      void run(async () => {
        if (entryId) await vaultApi.update(entryId, draft);
        else await vaultApi.create(draft);
        saved?.();
        close();
      }, '长期回忆已保存');
    }}>
      <Field label="回忆标题">{(id) => <Input id={id} required maxLength={300} value={draft.title} onChange={(event) => patch({ title: event.target.value })} />}</Field>
      <Field label="回忆内容">{(id) => <Textarea id={id} required rows={5} maxLength={4000} value={draft.content}
        onChange={(event) => patch({ content: event.target.value })} />}</Field>
      <div className="field-grid single-phone">
        <Field label="回忆类型">{(id) => <Select id={id} label="回忆类型" value={draft.kind} options={optionsFrom(kindLabels)}
          onChange={(kind) => patch({ kind })} />}</Field>
        <Field label="作用域">{(id) => <Select id={id} label="作用域" value={draft.scope}
          options={optionsFrom(scopeLabels).filter(({ value }) => value === 'character' || draft.source_chat_id || draft.scope === 'chat')}
          onChange={(scope) => patch({ scope })} />}</Field>
        <Field label="重要性">{(id) => <Select id={id} label="重要性" value={String(draft.importance)}
          options={[1, 2, 3, 4, 5].map((value) => ({ value: String(value), label: String(value) }))}
          onChange={(value) => patch({ importance: Number(value) })} />}</Field>
        <Switch label="置顶优先召回" checked={draft.pinned} onChange={(pinned) => patch({ pinned })} />
      </div>
      <Field label="回忆关键词">{(id) => <TagInput id={id} label="回忆关键词" value={draft.keywords}
        onChange={(keywords) => patch({ keywords: keywords.map((word) => word.slice(0, 40)).slice(0, 24) })} />}</Field>
      <div className="toolbar justify-end"><Button onClick={close} disabled={busy}>取消</Button>
        <Button type="submit" variant="primary" loading={busy}>保存回忆</Button></div>
    </form>
  </Dialog>;
}
