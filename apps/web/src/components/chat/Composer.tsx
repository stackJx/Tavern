import { SceneDirectorPanel, type ArmedCue } from './SceneDirectorPanel';
import { AtSign, ChevronDown, Clapperboard, Lightbulb, Send, Square, WandSparkles, Sparkles, RefreshCw, RotateCcw, X } from 'lucide-react';
import { DRAFT_POLISH_STYLE_OPTIONS, pacingConfigSchema } from '@tavern/shared';
import type { ChatDetail, DialogueDensity, DraftPolishStyle, PacingMode, ReplyLength } from '@tavern/shared';
import { Popover } from 'radix-ui';
import { useEffect, useId, useRef, useState } from 'react';
import { chatsApi } from '../../api/chats';
import { useAction } from '../../lib/actions';
import { useAccount, usePlayer } from '../../stores/account.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Button, Textarea } from '../ui';
import { GroupRosterBar } from './GroupRosterBar';

const pacingLabels = { beat: '一拍', balanced: '自然', story: '展开', off: '自由推进' } satisfies Record<PacingMode, string>;
const lengthLabels = { short: '简短', medium: '适中', long: '详细', auto: '随预设' } satisfies Record<ReplyLength, string>;
const densityLabels = { dialogue_first: '口语对白', balanced: '均衡', descriptive: '画面描写' } satisfies Record<DialogueDensity, string>;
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
  return <ChatComposer key={chat.id} chat={chat} />;
}

function ChatComposer({ chat }: { chat: ChatDetail }) {
  const draft = useChat((state) => state.drafts[chat.id] ?? '');
  const streaming = useChat((state) => state.generation?.id === chat.id);
  const busyGeneration = useChat((state) => Boolean(state.generation));
  const player = usePlayer();
  const sendShortcut = useUI((state) => state.sendShortcut);
  const pacingAction = useAction();
  const suggestionAction = useAction();
  const polishAction = useAction();
  const polishAbort = useRef<AbortController>(undefined);
  const [polishStyle, setPolishStyle] = useState<DraftPolishStyle>('natural');
  const [originalDraft, setOriginalDraft] = useState<string>();
  const [appliedStyle, setAppliedStyle] = useState<DraftPolishStyle>();
  useEffect(() => () => polishAbort.current?.abort(), []);
  const pacing = chat.pacing_config ?? defaultPacing;
  const [directorOpen, setDirectorOpen] = useState(false);
  const [armedCue, setArmedCue] = useState<ArmedCue>();
  const [suggestions, setSuggestions] = useState<string[]>();
  const suggestAbort = useRef<AbortController>(undefined);
  useEffect(() => () => suggestAbort.current?.abort(), []);
  const ready = Boolean(chat.model && chat.provider && !busyGeneration && !pacingAction.busy);
  const canSend = Boolean(draft.trim() && ready);
  const canContinue = Boolean(chat.messages.at(-1)?.role === 'assistant' && ready);
  const isGroup = chat.chat_mode === 'group';
  const input = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const directorId = useId();
  const [caret, setCaret] = useState<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const mention = isGroup && !busyGeneration && caret !== null
    ? draft.slice(0, caret).match(/(?:^|[^\p{L}\p{N}\p{M}_@])@([^@\n，。！？,;]*)$/u) : null;
  const choices = mention ? (chat.participants ?? []).flatMap(({ muted, character }) =>
    !muted && character && character.name.toLocaleLowerCase().startsWith(mention[1].toLocaleLowerCase()) ? [character] : []) : [];
  const active = Math.min(cursor, choices.length - 1);
  function choose(name: string) {
    if (!mention || caret === null) return;
    const value = draft.slice(0, caret - mention[1].length) + name + ' ' + draft.slice(caret);
    const index = caret - mention[1].length + name.length + 1;
    useChat.getState().setDraft(chat.id, value);
    setCaret(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(index, index);
    });
  }
  function resetPolish() {
    polishAbort.current?.abort();
    setOriginalDraft(undefined);
    setAppliedStyle(undefined);
  }
  useEffect(() => { if (!draft.trim()) resetPolish(); }, [draft]);
  function focusEnd() {
    requestAnimationFrame(() => {
      const field = input.current;
      if (field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); }
    });
  }
  function requestPolish(style: DraftPolishStyle) {
    if (!ready || !draft.trim() || polishAbort.current) return;
    const source = originalDraft ?? draft;
    setOriginalDraft(source);
    setPolishStyle(style);
    const controller = new AbortController();
    polishAbort.current = controller;
    void polishAction.run(async () => {
      try {
        const result = await chatsApi.polishDraft(chat.id, { draft: source, style }, controller.signal);
        if (!result || controller.signal.aborted || useChat.getState().drafts[chat.id] !== draft) return;
        useChat.getState().setDraft(chat.id, result.polished);
        setAppliedStyle(style);
        focusEnd();
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        polishAbort.current = undefined;
        useAccount.getState().refreshQuota();
      }
    });
  }
  const send = (selection = armedCue) => {
    if (canSend && !useChat.getState().generation) {
      setCaret(null);
      suggestAbort.current?.abort();
      resetPolish();
      void useChat.getState().generate(chat.id, { mode: 'send', content: draft, ...(selection && { sceneCue: selection.sceneCue }), ...(selection?.speakerCharacterId && { speakerCharacterId: selection.speakerCharacterId }) });
      setArmedCue(undefined);
      setDirectorOpen(false);
      setSuggestions(undefined);
    }
  };
  function requestSuggestions() {
    if (!ready || suggestAbort.current) return;
    setDirectorOpen(false);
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
    useChat.getState().setDraft(chat.id, value);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(value.length, value.length);
    });
  }
  return <div className="composer-dock">
    <form className="composer" onSubmit={(event) => { event.preventDefault(); send(); }}>
      {isGroup && <GroupRosterBar chat={chat} disabled={!ready}
        speak={(speakerCharacterId) => { setCaret(null); void useChat.getState().generate(chat.id, { mode: 'group_next', speakerCharacterId }); }} />}
      {directorOpen && <div id={directorId}><SceneDirectorPanel chat={chat} player={player} ready={ready} hasDraft={!!draft.trim()} initial={armedCue}
        onClose={() => setDirectorOpen(false)}
        onAttach={selection => { if (draft.trim()) send(selection); else { setArmedCue(selection); setDirectorOpen(false); } }}
        onDirectRun={({sceneCue, speakerCharacterId}) => {
          if (!ready || useChat.getState().generation) return;
          suggestAbort.current?.abort(); resetPolish(); setSuggestions(undefined); setCaret(null);
          void useChat.getState().generate(chat.id, {mode:'scene_cue', sceneCue, ...(speakerCharacterId && {speakerCharacterId})});
          setArmedCue(undefined); setDirectorOpen(false);
        }} /></div>}
      {!directorOpen && armedCue && <div className="composer-cue-banner">
        <span>✦ 将随下条消息触发：{armedCue.summaryLabel}</span>
        <Button size="sm" variant="ghost" onClick={()=>setDirectorOpen(true)}>修改</Button>
        <Button size="sm" variant="ghost" onClick={()=>setArmedCue(undefined)}>取消</Button>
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
      {originalDraft !== undefined && <div className="composer-polish toolbar" role="group" aria-label="草稿润色">
        <span role="status">{polishAction.busy ? '正在润色…' : appliedStyle
          ? '已润色 · ' + DRAFT_POLISH_STYLE_OPTIONS.find(option => option.value === appliedStyle)?.label : '原稿已保留'}</span>
        <select aria-label="润色风格" value={polishStyle} disabled={!ready || polishAction.busy}
          onChange={event => requestPolish(event.target.value as DraftPolishStyle)}>
          {DRAFT_POLISH_STYLE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <Button size="sm" variant="ghost" disabled={!ready || polishAction.busy} onClick={() => requestPolish(polishStyle)}><RefreshCw />换一版</Button>
        <Button size="sm" variant="ghost" onClick={() => { useChat.getState().setDraft(chat.id, originalDraft); resetPolish(); focusEnd(); }}><RotateCcw />还原原文</Button>
        <Button size="icon" variant="ghost" aria-label="关闭润色工具条" onClick={resetPolish}><X /></Button>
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
            polishAbort.current?.abort();
            useChat.getState().setDraft(chat.id, event.target.value);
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
              useChat.getState().setDraft(chat.id, value.slice(0, start) + open + value.slice(start, end) + close + value.slice(end));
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
          <Button variant="ghost" size="sm" disabled={!canContinue} onClick={() => void useChat.getState().generate(chat.id, { mode: 'continue' })}><WandSparkles />续写</Button>
          <Popover.Root>
            <Popover.Trigger asChild><Button variant="ghost" size="sm" disabled={streaming}
              aria-label={`推进节奏与回复篇幅，${pacingLabels[pacing.pacing_mode]} · ${lengthLabels[pacing.reply_length]}`}>
              {pacingLabels[pacing.pacing_mode]} · {lengthLabels[pacing.reply_length]}<ChevronDown />
            </Button></Popover.Trigger>
            <Popover.Portal><Popover.Content className="ui-menu composer-pacing" align="start" side="top" sideOffset={6} collisionPadding={12}>
              <ComposerChoices label="推进节奏" options={pacingLabels} value={pacing.pacing_mode} disabled={streaming || pacingAction.busy}
                change={(pacing_mode) => void pacingAction.run(() => useChat.getState().patch(chat.id, { pacing_config: { pacing_mode } }))} />
              <ComposerChoices label="回复篇幅" options={lengthLabels} value={pacing.reply_length} disabled={streaming || pacingAction.busy}
                change={(reply_length) => void pacingAction.run(() => useChat.getState().patch(chat.id, { pacing_config: { reply_length } }))} />
              <ComposerChoices label="对白密度" options={densityLabels} value={pacing.dialogue_density ?? 'balanced'} disabled={streaming || pacingAction.busy}
                change={(dialogue_density) => void pacingAction.run(() => useChat.getState().patch(chat.id, { pacing_config: { dialogue_density } }))} />
            </Popover.Content></Popover.Portal>
          </Popover.Root>
          <Button disabled={!ready} variant={directorOpen || armedCue ? 'secondary' : 'ghost'} size="sm" aria-expanded={directorOpen}
            aria-controls={directorOpen ? directorId : undefined} aria-label="导演"
            onClick={() => setDirectorOpen((open) => {
              if (!open) { suggestAbort.current?.abort(); setSuggestions(undefined); }
              return !open;
            })}><Clapperboard />导演</Button>
          {suggestionAction.busy
            ? <Button variant="ghost" size="sm" onClick={() => suggestAbort.current?.abort()}><Square />取消灵感</Button>
            : <Button variant="ghost" size="sm" disabled={!ready} onClick={requestSuggestions}><Lightbulb />灵感</Button>}
          {polishAction.busy
            ? <Button variant="ghost" size="sm" onClick={() => polishAbort.current?.abort()}><Square />取消润色</Button>
            : <span title={draft.trim() ? '根据已输入内容润色扩写发言' : '先输入一些想法再润色'}>
              <Button variant="ghost" size="sm" disabled={!draft.trim() || !ready} onClick={() => requestPolish(polishStyle)}><Sparkles />润色</Button>
            </span>}
        </div>
        <div className="composer-right">
          {streaming ? <Button variant="danger" onClick={() => void useChat.getState().stop()}><Square />停止生成</Button>
            : <Button variant="primary" type="submit" disabled={!canSend}><Send />发送</Button>}
        </div>
      </div>
    </form>
  </div>;
}
