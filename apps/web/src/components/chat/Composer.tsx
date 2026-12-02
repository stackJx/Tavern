import { AtSign, ChevronDown, Clapperboard, Lightbulb, Send, Square, WandSparkles, X } from 'lucide-react';
import { pacingConfigSchema } from '@tavern/shared';
import type { ChatDetail, PacingMode, ReplyLength } from '@tavern/shared';
import { Popover } from 'radix-ui';
import { useEffect, useId, useRef, useState } from 'react';
import { chatsApi } from '../../api/chats';
import { useAction } from '../../lib/actions';
import { useAccount, usePlayer } from '../../stores/account.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Button, Input, Textarea } from '../ui';
import { GroupRosterBar } from './GroupRosterBar';

const pacingLabels = { beat: '一拍', balanced: '自然', story: '展开', off: '自由推进' } satisfies Record<PacingMode, string>;
const lengthLabels = { short: '简短', medium: '适中', long: '详细', auto: '随预设' } satisfies Record<ReplyLength, string>;
const defaultPacing = pacingConfigSchema.parse({});
const pairs = new Map([['*', ['*', '*']], ['"', ['“', '”']], ['「', ['「', '」']]]);

function ComposerChoices<T extends string>({ label, options, value, disabled, change }: {
  label: string; options: Record<T, string>; value: T; disabled: boolean; change: (value: T) => void;
}) {
  const id = useId();
  return <fieldset className="composer-choices" disabled={disabled}>
    <legend>{label}</legend>
    <div className="toolbar">{(Object.keys(options) as T[]).map((option) => <label key={option}>
      <input type="radio" name={id} checked={option === value} onChange={() => change(option)} />{options[option]}
    </label>)}</div>
  </fieldset>;
}

export function Composer({ chat }: { chat: ChatDetail }) {
  const { drafts, setDraft, generation, generate, stop, patch } = useChat();
  const player = usePlayer();
  const { sendShortcut } = useUI();
  const pacingAction = useAction();
  const suggestionAction = useAction();
  const pacing = chat.pacing_config ?? defaultPacing;
  const [directorOpen, setDirectorOpen] = useState(false);
  const [directorNote, setDirectorNote] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>();
  const suggestAbort = useRef<AbortController>(undefined);
  useEffect(() => () => suggestAbort.current?.abort(), []);
  const draft = drafts[chat.id] ?? '';
  const streaming = generation?.id === chat.id;
  const ready = Boolean(chat.model && chat.provider && !generation && !pacingAction.busy);
  const canSend = Boolean(draft.trim() && ready);
  const canContinue = Boolean(chat.messages.at(-1)?.role === 'assistant' && ready);
  const isGroup = chat.chat_mode === 'group';
  const input = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const directorId = useId();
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
    if (canSend && !useChat.getState().generation) {
      setCaret(null);
      suggestAbort.current?.abort();
      void generate(chat.id, { mode: 'send', content: draft, directorNote: !player && directorOpen ? directorNote.trim() || undefined : undefined });
      setDirectorNote('');
      setDirectorOpen(false);
      setSuggestions(undefined);
    }
  };
  function requestSuggestions() {
    if (!ready || suggestAbort.current) return;
    const controller = new AbortController();
    suggestAbort.current = controller;
    setSuggestions(undefined);
    void suggestionAction.run(async () => {
      try {
        const result = await chatsApi.suggestions(chat.id, controller.signal);
        if (!controller.signal.aborted) setSuggestions(result.suggestions);
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        suggestAbort.current = undefined;
        useAccount.getState().refreshQuota();
      }
    });
  }
  function useSuggestion(text: string) {
    const previous = useChat.getState().drafts[chat.id] ?? '';
    const value = previous.trim() ? previous + (/\s$/.test(previous) ? '' : '\n') + text : text;
    setSuggestions(undefined);
    setDraft(chat.id, value);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(value.length, value.length);
    });
  }
  return <div className="composer-dock">
    <form className="composer" onSubmit={(event) => { event.preventDefault(); send(); }}>
      {isGroup && <GroupRosterBar chat={chat} disabled={!ready}
        speak={(speakerCharacterId) => { setCaret(null); void generate(chat.id, { mode: 'group_next', speakerCharacterId }); }} />}
      {!player && directorOpen && <div className="composer-director" id={directorId}>
        <Input aria-label="本轮导演指令" autoFocus maxLength={500} value={directorNote}
          placeholder="仅本轮生效，例如「让他注意到桌上的旧怀表」，发送后自动清空"
          onChange={(event) => setDirectorNote(event.target.value)} />
      </div>}
      {suggestions && <div className="composer-suggestions toolbar" role="group" aria-label="回复灵感">
        {suggestions.length ? suggestions.map((text, index) =>
          <Button key={index} size="sm" onClick={() => useSuggestion(text)}>{text}</Button>)
          : <span className="muted text-sm" role="status">模型未返回可用的回复灵感。</span>}
        <Button size="icon" variant="ghost" aria-label="收起回复灵感" onClick={() => {
          setSuggestions(undefined);
          input.current?.focus();
        }}><X /></Button>
      </div>}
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
            const { selectionStart: start, selectionEnd: end, selectionDirection: direction, value } = event.currentTarget;
            const pair = pairs.get(event.key);
            if (pair && start !== end && !event.metaKey && !event.ctrlKey && !event.altKey) {
              event.preventDefault();
              const [open, close] = pair;
              setDraft(chat.id, value.slice(0, start) + open + value.slice(start, end) + close + value.slice(end));
              setCaret(null);
              requestAnimationFrame(() => input.current?.setSelectionRange(start + open.length, end + open.length, direction));
              return;
            }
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
          <Popover.Root>
            <Popover.Trigger asChild><Button variant="ghost" size="sm" disabled={streaming}
              aria-label={`推进节奏与回复篇幅，${pacingLabels[pacing.pacing_mode]} · ${lengthLabels[pacing.reply_length]}`}>
              {pacingLabels[pacing.pacing_mode]} · {lengthLabels[pacing.reply_length]}<ChevronDown />
            </Button></Popover.Trigger>
            <Popover.Portal><Popover.Content className="ui-menu composer-pacing" align="start" side="top" sideOffset={6} collisionPadding={12}>
              <ComposerChoices label="推进节奏" options={pacingLabels} value={pacing.pacing_mode} disabled={streaming || pacingAction.busy}
                change={(pacing_mode) => void pacingAction.run(() => patch(chat.id, { pacing_config: { pacing_mode } }))} />
              <ComposerChoices label="回复篇幅" options={lengthLabels} value={pacing.reply_length} disabled={streaming || pacingAction.busy}
                change={(reply_length) => void pacingAction.run(() => patch(chat.id, { pacing_config: { reply_length } }))} />
            </Popover.Content></Popover.Portal>
          </Popover.Root>
          {!player && <Button variant={directorOpen ? 'secondary' : 'ghost'} size="sm" aria-expanded={directorOpen}
            aria-controls={directorOpen ? directorId : undefined} aria-label="本轮导演指令"
            onClick={() => setDirectorOpen((open) => !open)}><Clapperboard />导演</Button>}
          {suggestionAction.busy
            ? <Button variant="ghost" size="sm" onClick={() => suggestAbort.current?.abort()}><Square />取消灵感</Button>
            : <Button variant="ghost" size="sm" disabled={!ready} onClick={requestSuggestions}><Lightbulb />灵感</Button>}
        </div>
        <div className="composer-right">
          {streaming ? <Button variant="danger" onClick={() => void stop()}><Square />停止生成</Button>
            : <Button variant="primary" type="submit" disabled={!canSend}><Send />发送</Button>}
        </div>
      </div>
    </form>
  </div>;
}
