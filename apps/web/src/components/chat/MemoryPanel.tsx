import { BookOpenText, RotateCcw, Save, Sparkles, Square, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ChatDetail, ChatMemoryDetail, MemoryConfig } from '@tavern/shared';
import { chatsApi } from '../../api/chats';
import { useAction } from '../../lib/actions';
import { modelOptions } from '../../lib/model-display';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Field } from '../Field';
import { Badge, Button, Collapsible, ConfirmDialog, Input, Select, Slider, Switch, Textarea } from '../ui';
import type { Confirm } from '../ui';

export default function MemoryPanel({ chat }: { chat: ChatDetail }) {
  const providers = useCatalog((state) => state.providers) ?? [];
  const isGenerating = useChat((state) => state.generation?.id === chat.id);
  const running = useChat((state) => state.compacting.has(chat.id));
  const memoryFocus = useUI((state) => state.memoryFocus);
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState(chat.memory?.summary ?? '');
  const [status, setStatus] = useState<ChatMemoryDetail>();
  const [draft, setDraft] = useState(chat.memory_config);
  const [revision, setRevision] = useState(0);
  const [confirm, setConfirm] = useState<Confirm>();
  const focusFrom = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  const action = useAction();
  const stopAction = useAction();
  const config = chat.memory_config;
  const working = running || status?.compacting === true;
  const canChange = !working && !action.busy;
  const memory = chat.memory;
  const provider = providers.find(({ id }) => id === (draft.provider_id ?? chat.provider?.id));
  const choices = modelOptions(provider);

  useEffect(() => {
    if (!memoryFocus || focusFrom.current === memoryFocus) return;
    focusFrom.current = memoryFocus;
    setOpen(true);
    const timer = setTimeout(() => panel.current?.scrollIntoView({ block: 'nearest' }), 120);
    return () => clearTimeout(timer);
  }, [memoryFocus]);
  useEffect(() => { setSummary(memory?.summary ?? ''); }, [memory?.id, memory?.summary]);
  useEffect(() => { setDraft(config); }, [config]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function read() {
      try {
        const next = await chatsApi.memory(chat.id, controller.signal);
        if (!controller.signal.aborted) setStatus(next);
      } catch { /* Keep the last state while an overlay is closing or a request is interrupted. */ }
    }
    void read();
    const timer = setInterval(() => { if (working) void read(); }, 1200);
    return () => { controller.abort(); clearInterval(timer); };
  }, [chat.id, chat.active_leaf_message_id, chat.updated_at, memory?.id, working, open, revision]);

  const update = (fields: Partial<MemoryConfig>) => setDraft((config) => ({ ...config, ...fields }));
  function saveConfig(fields: Partial<MemoryConfig>) {
    void action.run(() => useChat.getState().patch(chat.id, { memory_config: fields }), '压缩设置已保存');
  }

  const caption = working ? '压缩中…' : memory?.is_stale ? '待重压'
    : memory ? `已压缩 ${memory.covered_message_count} 条` : !config.enabled ? '关闭' : '';
  const ratio = Math.round((status?.occupancyRatio ?? 0) * 100);
  return <div ref={panel} className="memory-panel">
    <Collapsible label="剧情记忆" icon={<BookOpenText size={16} />} open={open} onOpenChange={setOpen}
      indicator={caption && <Badge variant={memory?.is_stale ? 'warning' : working ? 'info' : 'default'}>{caption}</Badge>}>
      <div className="stack">
        <Switch label="启用自动压缩记忆" checked={config.enabled && config.mode === 'auto'} disabled={isGenerating || !canChange}
          onChange={(enabled) => saveConfig({ enabled, ...(enabled ? { mode: 'auto' as const } : {}) })} />
        <p className="muted text-xs" aria-live="polite">上下文已用 {ratio}% · {Math.round(config.compact_threshold_ratio * 100)}% 自动触发
          {status ? ` · 待压缩 ${status.uncompactedCount} 条` : ''}</p>
        <Field label="剧情记忆检查点">{(id) => <Textarea id={id} rows={7} value={summary} disabled={working} onChange={(event) => setSummary(event.target.value)}
          placeholder="压缩后会在这里保存核心事实、场景、剧情与伏笔。" />}</Field>
        <div className="toolbar memory-actions">
          <Button size="sm" disabled={!canChange || summary.trim() === (memory?.summary ?? '')} onClick={() => void action.run(async () => {
            await chatsApi.setMemory(chat.id, summary);
            await useChat.getState().syncMemory(chat.id);
            setRevision((value) => value + 1);
          }, '记忆已保存')}><Save />保存</Button>
          {working ? <Button size="sm" variant="ghost" loading={stopAction.busy} onClick={() => void stopAction.run(async () => {
            await chatsApi.abortMemory(chat.id);
            setRevision((value) => value + 1);
          })}><Square />停止压缩</Button> : <Button size="sm" variant="secondary" disabled={!canChange} onClick={() => void action.run(async () => {
            await useChat.getState().compact(chat.id, { force: true, fromScratch: memory?.is_stale });
            setRevision((value) => value + 1);
          }, '剧情记忆已更新')}><Sparkles />立即压缩</Button>}
          {memory && <Button size="sm" variant="ghost" disabled={!canChange} onClick={() => setConfirm({
            title: '回退剧情记忆？', description: '删除当前检查点，恢复上一版记忆；没有旧版时恢复原文。', label: '回退',
            action: async () => {
              await chatsApi.rollbackMemory(chat.id);
              await useChat.getState().syncMemory(chat.id);
              setRevision((value) => value + 1);
            },
          })}><RotateCcw />回退上一版</Button>}
          {memory && <Button size="sm" variant="ghost" disabled={!canChange} onClick={() => setConfirm({
            title: '清空当前路径的检查点？', description: '当前路径上的记忆版本将被删除，聊天原文会重新参与上下文组装。', label: '清空',
            action: async () => {
              await chatsApi.clearMemory(chat.id);
              await useChat.getState().syncMemory(chat.id);
              setRevision((value) => value + 1);
            },
          })}><Trash2 />清空</Button>}
        </div>
        <Collapsible label="压缩高级设置">
          <form className="stack memory-config" onSubmit={(event) => { event.preventDefault(); saveConfig(draft); }}>
            <Slider label="自动触发水位（%）" min={40} max={92} value={Math.round(draft.compact_threshold_ratio * 100)}
              onChange={(value) => { if (value !== undefined) update({ compact_threshold_ratio: value / 100 }); }} />
            <div className="field-grid">
              <Field label="保留最近原文">{(id) => <Input id={id} type="number" min={2} max={30} required value={draft.keep_recent_messages}
                onChange={(event) => update({ keep_recent_messages: Number(event.target.value) })} />}</Field>
              <Field label="最小待压缩条数">{(id) => <Input id={id} type="number" min={4} max={100} required value={draft.min_messages_to_compact}
                onChange={(event) => update({ min_messages_to_compact: Number(event.target.value) })} />}</Field>
            </div>
            <Switch label="跳过已压缩原文" checked={draft.skip_compacted_history} onChange={(skip_compacted_history) => update({ skip_compacted_history })} />
            <Field label="执行方式">{(id) => <Select id={id} label="执行方式" options={[{ value: 'auto', label: '自动' }, { value: 'manual', label: '只手动执行' }]}
              value={draft.mode} onChange={(mode) => update({ mode })} />}</Field>
            <Field label="压缩专用 Provider">{(id) => <Select id={id} label="压缩专用 Provider" value={draft.provider_id ?? ''}
              options={[{ value: '', label: '跟随当前会话' }, ...providers.map(({ id, name }) => ({ value: id, label: name }))]}
              onChange={(value) => update({ provider_id: value || null, model_override: null })} />}</Field>
            <Field label="压缩专用模型">{(id) => <>
              <Input id={id} list={id + '-models'} value={draft.model_override ?? ''} placeholder={draft.provider_id ? '使用专用 Provider 的默认模型' : '跟随当前会话模型'}
                onChange={(event) => update({ model_override: event.target.value || null })} />
              <datalist id={id + '-models'}>{choices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</datalist>
            </>}</Field>
            <Field label="记忆最大长度（Token）">{(id) => <Input id={id} type="number" min={200} max={2500} required value={draft.max_summary_tokens}
              onChange={(event) => update({ max_summary_tokens: Number(event.target.value) })} />}</Field>
            <Field label="自定义压缩指令">{(id) => <Textarea id={id} rows={3} value={draft.custom_prompt} placeholder="留空使用四段结构化压缩指令"
              onChange={(event) => update({ custom_prompt: event.target.value })} />}</Field>
            <Button type="submit" disabled={isGenerating || !canChange}>保存压缩设置</Button>
          </form>
        </Collapsible>
      </div>
    </Collapsible>
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </div>;
}
