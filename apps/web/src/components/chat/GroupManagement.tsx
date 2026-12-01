import type { ChatDetail, ChatParticipant } from '@tavern/shared';
import { UserRoundMinus, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { chatsApi } from '../../api/chats';
import { useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { Avatar } from '../Avatar';
import { Field } from '../Field';
import { Button, Collapsible, ConfirmDialog, Input, Select, Switch } from '../ui';

function MemberEditor({ member, disabled, save, remove }: {
  member: ChatParticipant; disabled: boolean;
  save: (changes: { sort_order?: number; talkativeness?: number; muted?: boolean }) => void; remove: () => void;
}) {
  const name = member.character?.name ?? '角色';
  const [order, setOrder] = useState(String(member.sort_order));
  const [weight, setWeight] = useState(String(member.talkativeness));
  return <div className="panel stack group-member">
    <div className="toolbar"><Avatar name={name} path={member.character?.avatar_path} className="group-avatar" /><strong className="break-text">{name}</strong></div>
    <div className="field-grid">
      <Field label="发言顺序">{(id) => <Input id={id} type="number" step={1} value={order} disabled={disabled}
        onChange={(event) => setOrder(event.target.value)} />}</Field>
      <Field label="发言权重">{(id) => <Input id={id} type="number" min={0} max={1} step={0.05} value={weight} disabled={disabled}
        onChange={(event) => setWeight(event.target.value)} />}</Field>
    </div>
    <div className="toolbar group-member-actions">
      <Switch label={'静音 ' + name} checked={member.muted} disabled={disabled} onChange={(muted) => save({ muted })} />
      <Button size="sm" disabled={disabled || !order || !weight || !Number.isSafeInteger(Number(order)) || Number(weight) < 0 || Number(weight) > 1
        || (Number(order) === member.sort_order && Number(weight) === member.talkativeness)}
        onClick={() => save({ sort_order: Number(order), talkativeness: Number(weight) })}>应用</Button>
      <Button size="icon" variant="ghost" aria-label={'移出 ' + name} disabled={disabled} onClick={remove}><UserRoundMinus /></Button>
    </div>
  </div>;
}

export default function GroupManagement({ chat }: { chat: ChatDetail }) {
  const characters = useCatalog((state) => state.characters) ?? [];
  const generation = useChat((state) => state.generation);
  const apply = useChat((state) => state.patch);
  const [added, setAdded] = useState('');
  const [remove, setRemove] = useState<ChatParticipant>();
  const { busy, run } = useAction();
  const members = chat.participants ?? [];
  const available = characters.filter(({ id }) => !members.some(({ character_id }) => character_id === id));
  const disabled = busy || generation?.id === chat.id;
  const selected = available.some(({ id }) => id === added) ? added : '';
  const update = (result: ChatDetail) => {
    if (useChat.getState().id === result.id) useChat.getState().setDetail(result);
  };
  return <Collapsible label="群聊成员管理" icon={<UsersRound size={16} />}>
    <div className="stack group-settings">
      <Field label="发言策略">{(id) => <Select id={id} label="发言策略" value={chat.group_config.activation_strategy} disabled={disabled}
        options={[{ value: 'round_robin', label: '按顺序轮流' }, { value: 'random', label: '按权重随机' }, { value: 'manual', label: '仅点名发言' }]}
        onChange={(activation_strategy) => void run(() => apply(chat.id, { group_config: { activation_strategy } }))} />}</Field>
      {chat.group_config.activation_strategy !== 'manual' && <>
        <Field label="每轮发言数">{(id) => <Select id={id} label="每轮发言数" value={String(chat.group_config.auto_continue_count)} disabled={disabled}
          options={[1, 2, 3].map((n) => ({ value: String(n), label: n + ' 条' }))}
          onChange={(value) => void run(() => apply(chat.id, { group_config: { auto_continue_count: Number(value) } }))} />}</Field>
        {chat.group_config.activation_strategy === 'random' && <Switch label="允许同角色连续发言" checked={chat.group_config.allow_self_reply} disabled={disabled}
          onChange={(allow_self_reply) => void run(() => apply(chat.id, { group_config: { allow_self_reply } }))} />}
      </>}
      {members.map((member) => <MemberEditor key={member.character_id + ':' + member.sort_order + ':' + member.talkativeness}
        member={member} disabled={disabled} save={(fields) => void run(async () =>
          update(await chatsApi.updateParticipant(chat.id, member.character_id, fields)))}
        remove={() => {
          if (members.length <= 2) { void run(async () => { throw new Error('群聊至少需要保留两位角色'); }); return; }
          setRemove(member);
        }} />)}
      {members.length < 6 && available.length > 0 && <div className="stack">
        <Field label="邀请角色">{(id) => <Select id={id} label="邀请角色" value={selected} disabled={disabled} onChange={setAdded}
          options={available.map(({ id, name }) => ({ value: id, label: name }))} />}</Field>
        <Button disabled={disabled || !selected} onClick={() => void run(async () => {
          update(await chatsApi.addParticipant(chat.id, selected));
          setAdded('');
        })}>添加成员</Button>
      </div>}
      <ConfirmDialog confirm={remove && {
        title: '移出群聊？', description: '此角色的历史消息会继续保留。', action: async () =>
          update(await chatsApi.removeParticipant(chat.id, remove.character_id)),
      }} onClose={() => setRemove(undefined)} />
    </div>
  </Collapsible>;
}
