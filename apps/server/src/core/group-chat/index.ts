import type { ChatParticipant, GroupConfig, Message } from '@tavern/shared';

export class SpeakerError extends Error {
  constructor(readonly code: 'NO_ACTIVE_SPEAKER' | 'INVALID_SPEAKER' | 'SPEAKER_REQUIRED', message: string) { super(message); }
}

export function selectNextSpeaker(options: {
  participants: readonly ChatParticipant[]; config: GroupConfig; previous?: string | null;
  explicit?: string; text?: string; random?: () => number;
}) {
  const { participants, config, previous, explicit, text, random = Math.random } = options;
  const ordered = [...participants].sort((a, b) => a.sort_order - b.sort_order);
  const active = ordered.filter(({ muted }) => !muted);
  if (!active.length) throw new SpeakerError('NO_ACTIVE_SPEAKER', 'The group has no unmuted speakers');
  if (explicit) {
    const selected = active.find(({ character_id }) => character_id === explicit);
    if (!selected) throw new SpeakerError('INVALID_SPEAKER', 'The selected character is not an unmuted group member');
    return selected;
  }
  if (text) {
    const byName = active.toSorted((a, b) => (b.character?.name.length ?? 0) - (a.character?.name.length ?? 0));
    for (let index = text.indexOf('@'); index >= 0; index = text.indexOf('@', index + 1)) {
      if (index > 0 && /[\p{L}\p{N}\p{M}_]/u.test(text[index - 1])) continue;
      const match = byName.find(({ character }) => character && text.startsWith(character.name, index + 1)
        && !/[\p{L}\p{N}\p{M}_]/u.test(text.slice(index + 1 + character.name.length, index + 3 + character.name.length).match(/^./u)?.[0] ?? ''));
      if (match) return match;
    }
  }
  if (config.activation_strategy === 'manual') throw new SpeakerError('SPEAKER_REQUIRED', 'Mention or choose a group speaker');
  if (config.activation_strategy === 'round_robin') {
    const start = ordered.findIndex(({ character_id }) => character_id === previous);
    return [...ordered.slice(start + 1), ...ordered.slice(0, start + 1)].find(({ muted }) => !muted)!;
  }
  const candidates = !config.allow_self_reply && active.length > 1 ? active.filter(({ character_id }) => character_id !== previous) : active;
  const sum = candidates.reduce((total, { talkativeness }) => total + talkativeness, 0);
  if (!sum) return candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))];
  let choice = random() * sum;
  return candidates.find(({ talkativeness }) => (choice -= talkativeness) < 0) ?? candidates.findLast(({ talkativeness }) => talkativeness > 0)!;
}

export function labelGroupHistory<T extends Pick<Message, 'role' | 'content'>>(message: T, name: string | undefined): T {
  if (message.role !== 'assistant' || !name) return message;
  const label = name.replace(/[\[\]\r\n]/g, ' ').trim() || '角色';
  return { ...message, content: '[' + label + ']: ' + message.content };
}

export function groupCast(speaker: string, participants: readonly ChatParticipant[]) {
  const summarize = (text: string) => Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, 100).join('');
  const others = participants.flatMap(({ muted, character }) => !muted && character && character.id !== speaker
    ? [{ name: character.name, profile: summarize(character.personality || character.description) }] : []);
  return '【在场群成员档案】' + JSON.stringify(others) + '\n你只需扮演并输出 {{char}} 自己的动作与台词，严禁替其他角色代言。';
}
