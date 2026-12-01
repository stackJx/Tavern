import type { ChatDetail } from '@tavern/shared';
import { ArrowRight, UsersRound } from 'lucide-react';
import { Avatar } from '../Avatar';
import { Button } from '../ui';

export function GroupRosterBar({ chat, disabled, speak }: { chat: ChatDetail; disabled: boolean; speak: (id?: string) => void }) {
  const activeSpeaker = chat.messages.findLast(({ role }) => role === 'assistant')?.speaker_character_id;
  const members = chat.participants ?? [];
  const canSchedule = chat.group_config.activation_strategy !== 'manual' && members.some(({ muted }) => !muted);
  return <section className="group-roster" aria-label="群聊排班">
    <div className="group-roster-header">
      <span><UsersRound size={16} aria-hidden="true" />在场角色</span>
      {canSchedule && <Button variant="ghost" size="sm" disabled={disabled} onClick={() => speak()}>下一位<ArrowRight /></Button>}
    </div>
    <div className="group-roster-members">{members.map(({ character_id, character, muted }) => {
      const name = character?.name ?? '角色';
      return <Button key={character_id} variant={activeSpeaker === character_id ? 'secondary' : 'ghost'} className="group-actor"
        disabled={disabled || muted} aria-label={muted ? name + '已静音' : '让' + name + '发言'} title={muted ? name + '已静音' : name}
        onClick={() => speak(character_id)}>
        <Avatar name={name} path={character?.avatar_path} className="group-avatar" /><span>{name}</span>
      </Button>;
    })}</div>
  </section>;
}
