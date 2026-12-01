import { AtSign, Send, Square, WandSparkles } from 'lucide-react';
import type { ChatDetail } from '@tavern/shared';
import { useId, useRef, useState } from 'react';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Button, Textarea } from '../ui';
import { GroupRosterBar } from './GroupRosterBar';

export function Composer({ chat }: { chat: ChatDetail }) {
  const { drafts, setDraft, generation, generate, stop } = useChat();
  const { sendShortcut } = useUI();
  const draft = drafts[chat.id] ?? '';
  const streaming = generation?.id === chat.id;
  const canSend = Boolean(draft.trim() && chat.model && chat.provider && !generation);
  const canContinue = Boolean(chat.messages.at(-1)?.role === 'assistant' && chat.model && chat.provider && !generation);
  const isGroup = chat.chat_mode === 'group';
  const input = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [caret, setCaret] = useState<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const mention = isGroup && !generation && caret !== null
    ? draft.slice(0, caret).match(/(?:^|[^\p{L}\p{N}\p{M}_@])@([^@\n，。！？,;]*)$/u) : null;
  const choices = mention ? (chat.participants ?? []).flatMap(({ muted, character }) =>
    !muted && character && character.name.toLocaleLowerCase().startsWith(mention[1].toLocaleLowerCase()) ? [character] : []) : [];
  const active = Math.min(cursor, choices.length - 1);
  function choose(name: string) {
    if (!mention || caret === null) return;
    const value = draft.slice(0, caret - mention[1].length) + name + ' ' + draft.slice(caret);
    const index = caret - mention[1].length + name.length + 1;
    setDraft(chat.id, value);
    setCaret(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(index, index);
    });
  }
  const send = () => {
    if (canSend) {
      setCaret(null);
      void generate(chat.id, { mode: 'send', content: draft });
    }
  };
  return <div className="composer-dock">
    <form className="composer" onSubmit={(event) => { event.preventDefault(); send(); }}>
      {isGroup && <GroupRosterBar chat={chat} disabled={!!generation || !chat.model || !chat.provider}
        speak={(speakerCharacterId) => { setCaret(null); void generate(chat.id, { mode: 'group_next', speakerCharacterId }); }} />}
      <div className={isGroup ? 'group-input-wrap' : 'contents'}>
        {!!choices.length && <div className="group-mentions" role="listbox" aria-label="选择点名角色" id={listId}>
          {choices.map(({ id, name }, index) => <Button key={id} variant={index === active ? 'secondary' : 'ghost'} role="option"
            aria-selected={index === active} id={listId + '-' + index} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(name)}>
            <AtSign aria-hidden="true" />{name}</Button>)}
        </div>}
        <Textarea ref={input} className="composer-input" aria-label="输入消息" placeholder={isGroup ? '输入对话内容… 使用 @ 点名角色' : '输入对话内容…'}
          value={draft} aria-autocomplete={isGroup ? 'list' : undefined} aria-controls={choices.length ? listId : undefined}
          aria-activedescendant={choices.length ? listId + '-' + active : undefined} onChange={(event) => {
            setDraft(chat.id, event.target.value);
            if (isGroup) { setCaret(event.target.selectionStart); setCursor(0); }
          }}
          onSelect={isGroup ? (event) => setCaret(event.currentTarget.selectionStart) : undefined}
          onBlur={isGroup ? () => setCaret(null) : undefined}
          rows={1} autoResize maxRows={6} onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (choices.length) {
              if (event.key === 'Escape') { event.preventDefault(); setCaret(null); return; }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setCursor((active + (event.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length);
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                choose(choices[active].name);
                return;
              }
            }
            if (event.key !== 'Enter') return;
            const sendKey = sendShortcut === 'enter' ? !event.shiftKey : event.metaKey || event.ctrlKey;
            if (sendKey) { event.preventDefault(); send(); }
          }} />
      </div>
      <div className="composer-controls">
        <div className="composer-left">
          <Button variant="ghost" size="sm" disabled={!canContinue} onClick={() => void generate(chat.id, { mode: 'continue' })}><WandSparkles />续写</Button>
        </div>
        <div className="composer-right">
          {streaming ? <Button variant="danger" onClick={() => void stop()}><Square />停止生成</Button>
            : <Button variant="primary" type="submit" disabled={!canSend}><Send />发送</Button>}
        </div>
      </div>
    </form>
  </div>;
}
