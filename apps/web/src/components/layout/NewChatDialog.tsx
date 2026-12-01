import { MessagesSquare, Upload, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { chatsApi } from '../../api/chats';
import { useChat } from '../../stores/chat.store';
import { useAction } from '../../lib/actions';
import { startChat } from '../../lib/start-chat';
import { usePlayer } from '../../stores/account.store';
import { useCatalog } from '../../stores/catalog.store';
import { useUI } from '../../stores/ui.store';
import { Field } from '../Field';
import { FileButton } from '../FileButton';
import { Avatar } from '../Avatar';
import { Button, Collapsible, Dialog, EmptyState, Input, Select, Skeleton, Tabs } from '../ui';

function NewChatPicker({ close }: { close: () => void }) {
  const player = usePlayer();
  const characters = useCatalog((state) => state.characters);
  const navigate = useUI((state) => state.navigate);
  const [selected, setSelected] = useState('');
  const [participants, setParticipants] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const { run, busy } = useAction();
  if (!characters) return <Skeleton />;
  if (!characters.length) return <EmptyState icon={<MessagesSquare />} title="还没有角色"
    action={<Button variant="primary" onClick={() => { close(); navigate('characters'); }}>前往角色库</Button>} />;
  const characterId = selected || characters[0].id;
  const single = <div className="stack"><div className="pick-character-grid">
    {characters.map((character) => <button key={character.id} className="pick-character" aria-label={`与${character.name}开聊`} disabled={busy}
      onClick={() => void run(async () => { await startChat(character.id); close(); })}>
      <Avatar name={character.name} path={character.avatar_path} className="pick-avatar" defer />
      <strong>{character.name}</strong>
    </button>)}
  </div>
    {!player && <Collapsible label="导入 ST .jsonl 记录" icon={<Upload size={16} />}>
      <div className="stack">
        <Field label="导入到角色">{(id) => <Select id={id} label="导入到角色" value={characterId} onChange={setSelected}
          options={characters.map(({ id, name }) => ({ label: name, value: id }))} />}</Field>
        <div className="toolbar"><FileButton accept=".jsonl" disabled={busy} onFile={(file) => void run(async () => {
          const chat = await chatsApi.importJsonl(file, characterId);
          useChat.getState().setDetail(chat);
          close();
          navigate('chats', chat.id);
          await useCatalog.getState().refresh('chats');
        }, '对话已导入')}>选择 .jsonl 文件</FileButton></div>
      </div>
    </Collapsible>}
  </div>;
  const group = <form className="stack group-create" onSubmit={(event) => {
    event.preventDefault();
    if (participants.length < 2 || busy) return;
    void run(async () => {
      const chat = await chatsApi.create({ chat_mode: 'group', participant_ids: participants, title: title.trim() || undefined });
      useChat.getState().setDetail(chat);
      close();
      navigate('chats', chat.id);
      await useCatalog.getState().refresh('chats');
    }, '群聊已创建');
  }}>
    <Field label="房间名称">{(id) => <Input id={id} value={title} onChange={(event) => setTitle(event.target.value)}
      maxLength={100} placeholder="留空使用角色名称" />}</Field>
    <p className="muted text-sm">选择 2–6 位角色 · 已选 {participants.length} 位</p>
    <div className="pick-character-grid">{characters.map((character) => {
      const on = participants.includes(character.id);
      return <Button key={character.id} className="pick-character group-pick" aria-label={'选择 ' + character.name} aria-pressed={on}
        disabled={busy || (!on && participants.length >= 6)}
        onClick={() => setParticipants(on ? participants.filter((id) => id !== character.id) : [...participants, character.id])}>
        <Avatar name={character.name} path={character.avatar_path} className="pick-avatar" defer /><strong>{character.name}</strong>
      </Button>;
    })}</div>
    <Button type="submit" variant="primary" loading={busy} disabled={participants.length < 2}><UsersRound />创建群聊</Button>
  </form>;
  return <Tabs label="对话类型" className="new-chat-tabs" tabs={[
    { id: 'single', label: '单人对话', content: single },
    { id: 'group', label: '多角色群聊', content: group },
  ]} />;
}

export function NewChatDialog() {
  const { newChat, setNewChat } = useUI();
  return <Dialog open={newChat} onOpenChange={setNewChat} title="新建对话">
    {newChat && <NewChatPicker close={() => setNewChat(false)} />}
  </Dialog>;
}
