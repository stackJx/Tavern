import { initialState } from '@tavern/shared/state-utils';
import type { ChatDetail, StateField, StateValue } from '@tavern/shared';
import { Activity, ChevronDown, Pencil, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { chatsApi } from '../../api/chats';
import { useAction } from '../../lib/actions';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Badge, Button, ConfirmDialog, Dialog } from '../ui';
import { SandboxHud } from './SandboxHud';
import { StateValueInput } from './StateValueInput';

const emptyDelta: Record<string, unknown> = {};

function FieldDisplay({ field, value }: { field: StateField; value: StateValue }) {
  if (Array.isArray(value)) return <span className="state-tags">{value.length
    ? value.map((item) => <Badge key={item}>{item}</Badge>) : <span className="quiet">空</span>}</span>;
  if (typeof value === 'boolean') return <Badge variant={value ? 'success' : 'default'}>{value ? '开启' : '关闭'}</Badge>;
  const text = String(value) || '—';
  if (field.display === 'badge') return <Badge variant="accent">{text}{field.unit && ' ' + field.unit}</Badge>;
  return <span className={typeof value === 'number' ? 'mono' : ''}>{text}{field.unit && ' ' + field.unit}</span>;
}

export default function StateHudPanel({ chat, defaultOpen = true }: { chat: ChatDetail; defaultOpen?: boolean }) {
  const config = chat.character.state_config;
  const current = chat.state;
  const state = useMemo(() => initialState(config, current?.state), [config, current?.state]);
  const delta = current?.delta ?? emptyDelta;
  const fields = config.fields.filter((field) => field.display !== 'hidden');
  const [open, setOpen] = useState(defaultOpen);
  const [editing, setEditing] = useState<{ field: StateField; value: StateValue }>();
  const [showDeltas, setShowDeltas] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { run, busy } = useAction();
  const generating = useChat((state) => state.generation?.id === chat.id);
  const node = chat.chat_mode === 'group' ? chat.messages.findLast((message) =>
    message.role === 'assistant' && (message.speaker_character_id ?? chat.character_id) === chat.character.id) : chat.messages.at(-1);
  const disabled = !node || generating || busy;
  const snapshot = current && [current.message_id, current.swipe_index, current.updated_at].join(':');

  useEffect(() => {
    setShowDeltas(Boolean(snapshot));
    const timeout = setTimeout(() => setShowDeltas(false), 2800);
    return () => clearTimeout(timeout);
  }, [snapshot]);

  function draftAction(text: string) {
    if (useChat.getState().generation?.id === chat.id) return;
    const before = useChat.getState().drafts[chat.id];
    useChat.getState().setDraft(chat.id, before?.trim() ? before + '\n' + text : text);
    if (useUI.getState().contextMobile) useUI.getState().setContext(false, false);
  }

  return <section className="state-hud" aria-label="剧情状态">
    <div className="state-hud-header">
      <Button variant="ghost" size="sm" className="state-hud-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Activity className="accent" aria-hidden="true" />剧情状态<ChevronDown className={open ? 'state-chevron open' : 'state-chevron'} aria-hidden="true" />
      </Button>
      {open && config.fields.length > 0 && <Button variant="ghost" size="icon" aria-label="重置剧情状态" title="重置剧情状态" disabled={disabled}
        onClick={() => setConfirm(true)}><RotateCcw /></Button>}
    </div>
    {open && <div className="state-hud-body">
      {config.mode === 'sandbox' && config.sandbox_html && <SandboxHud html={config.sandbox_html} state={state} delta={delta}
        characterName={chat.character.name} userName={chat.persona?.name ?? 'User'} onAction={draftAction} />}
      {fields.length > 0 && <div className="state-grid">{fields.map((field) => {
        const value = state[field.key];
        const change = delta[field.key];
        const min = field.min ?? 0;
        const max = field.max ?? 100;
        const bar = field.display === 'bar' && typeof value === 'number' && max > min && Number.isFinite(max - min);
        return <Button className="state-item" key={field.key} variant="ghost" disabled={disabled}
          aria-label={'编辑' + field.label} onClick={() => setEditing({ field, value })}>
          <span className="state-item-label">{field.label}<Pencil aria-hidden="true" /></span>
          <span className="state-item-value"><FieldDisplay field={field} value={value} />
            {showDeltas && typeof change === 'number' && change !== 0 && <Badge className="state-delta mono"
              variant={change > 0 ? 'success' : 'warning'}>{change > 0 ? '+' : ''}{Number(change.toPrecision(8))}</Badge>}
          </span>
          {bar && <span className="state-meter" aria-hidden="true"><span style={{ width: Math.max(0, Math.min(100, (value - min) / (max - min) * 100)) + '%' }} /></span>}
        </Button>;
      })}</div>}
    </div>}
    <Dialog open={!!editing} onOpenChange={(value) => { if (!value) setEditing(undefined); }} title={editing ? '编辑' + editing.field.label : '编辑剧情状态'}>
      {editing && <form className="stack state-field" onSubmit={(event) => {
        event.preventDefault();
        if (!node || disabled || (editing.field.type === 'number' && typeof editing.value !== 'number')) return;
        void run(async () => {
          await chatsApi.setState(chat.id, node.id, node.active_swipe_index, { [editing.field.key]: editing.value });
          await useChat.getState().load(chat.id);
          setEditing(undefined);
        }, '剧情状态已更新');
      }}>
        <StateValueInput field={editing.field} label="当前值" value={editing.value} onChange={(value) => setEditing({ ...editing, value })} />
        <div className="toolbar justify-end"><Button onClick={() => setEditing(undefined)}>取消</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={disabled || (editing.field.type === 'number' && editing.value === '')}>保存状态</Button></div>
      </form>}
    </Dialog>
    <ConfirmDialog confirm={confirm ? {
      title: '重置剧情状态？', description: '将当前消息版本的状态恢复为角色默认值。', label: '重置状态',
      action: async () => { await chatsApi.resetState(chat.id); await useChat.getState().load(chat.id); },
    } : undefined} onClose={() => setConfirm(false)} />
  </section>;
}
