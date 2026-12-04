import { parseSceneCueMeta } from '@tavern/shared';
import type { ChatDetail, Message } from '@tavern/shared';
import { stateEnabled } from '@tavern/shared/state-utils';
import { ChevronLeft, ChevronRight, EyeOff, FileText, RefreshCw, Square, Theater, Volume2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent } from 'react';
import { assetUrl } from '../../api/client';
import { useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { speechProvider, useSpeech } from '../../stores/speech.store';
import { Avatar } from '../Avatar';
import { IllustrationControls, illustrationsFor } from '../illustrations/IllustrationControls';
import { GenerationStatus } from './GenerationStatus';
import { useRegexDisplay } from '../regex/use-regex-display';
import { Badge, Button, Dialog, Tooltip } from '../ui';
import { AmbienceControls } from './AmbienceControls';
import { chatShortcutBlocked } from './chat-shortcuts';
import { activeSpeaker, chosenPortrait, displayPath, portraitFrameClass, splitStoryBeats } from './chat-visuals';
import { Composer } from './Composer';

const Markdown = lazy(() => import('./Markdown'));
const StateHudPanel = lazy(() => import('../state/StateHudPanel'));
function Dialogue({ text }: { text: string }) {
  return <Suspense fallback={<p className="pre-wrap">{text}</p>}><Markdown>{text}</Markdown></Suspense>;
}

function SpeechButton({ chat, message }: { chat: ChatDetail; message: Message }) {
  const providers = useCatalog((state) => state.ttsProviders);
  const config = activeSpeaker(chat, message)?.voice_config;
  const provider = speechProvider(providers, config);
  const key = chat.id + ':theater:' + message.id + ':' + message.active_swipe_index + ':' + message.updated_at;
  const status = useSpeech((state) => state.key === key ? state.status : undefined);
  useEffect(() => () => useSpeech.getState().stop(key), [key]);
  const speakMode = config?.speak_mode ?? 'dialogue_only';
  const label = status === 'ready' ? '播放语音' : status ? '停止朗读' : speakMode === 'all' ? '朗读全文' : '朗读台词';
  if (!provider || !message.content.trim()) return null;
  return <Tooltip label={label}><Button size="icon" variant="ghost" aria-label={label} onClick={() => void useSpeech.getState().play(key, {
    chatId: chat.id, messageId: message.id, text: message.content.slice(0, 8000), speak_mode: speakMode, provider, config,
  })}>{status && status !== 'ready' ? <Square /> : <Volume2 />}</Button></Tooltip>;
}

const sceneAt = (message: Message) => message.role === 'system' ? parseSceneCueMeta(message.metadata) : undefined;

function speakerName(chat: ChatDetail, message: Message) {
  if (message.role === 'user') return chat.persona?.name ?? 'User';
  if (message.role === 'system') return parseSceneCueMeta(message.metadata)?.label ?? '系统';
  return activeSpeaker(chat, message)?.name ?? (typeof message.metadata.speaker === 'string' ? message.metadata.speaker : chat.character.name);
}

export default function VisualNovelStage({ chat }: { chat: ChatDetail }) {
  const generation = useChat((state) => state.generation?.id === chat.id ? state.generation : undefined);
  const hasGeneration = useChat((state) => Boolean(state.generation));
  const { busy, run } = useAction();
  const [target, setTarget] = useState('');
  const [records, setRecords] = useState(false);
  const [beatIndex, setBeatIndex] = useState(0);
  const [showFullBeat, setShowFullBeat] = useState(false);
  const [gallery, setGallery] = useState(false);
  const dialogue = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const hideInterface = useRef<HTMLButtonElement>(null);
  const restoreInterface = useRef<HTMLButtonElement>(null);
  const wasGallery = useRef(false);
  const messages = chat.messages;
  const currentIndex = target ? messages.findIndex(({ id }) => id === target) : -1;
  const index = currentIndex >= 0 ? currentIndex : messages.length - 1;
  const current = messages[index];
  const currentCue = current ? sceneAt(current) : undefined;
  const activeSceneCue = useMemo(() => {
    for (let i = index; i >= 0; i--) {
      const cue = sceneAt(messages[i]);
      if (cue) return cue;
    }
  }, [index, messages]);
  const speaker = current?.role === 'assistant' ? activeSpeaker(chat, current) ?? chat.character : chat.character;
  const latestArt = useMemo(() => {
    for (let i = index; i >= 0; i--) {
      const art = illustrationsFor(chat, messages[i]).at(-1);
      if (art) return art;
    }
  }, [chat.illustrations, messages, index]);
  const background = assetUrl(latestArt?.asset_path ?? chat.visual_config.background_path);
  const portraitItem = chosenPortrait({ ...chat, character: speaker }, true, current);
  const portrait = assetUrl(portraitItem?.path);
  const config = chat.character.state_config;
  const showHud = stateEnabled(config, chat.state_enabled) && config.hud_position === 'top';
  const prepared = useMemo(() => displayPath(chat), [chat.messages, chat.character, chat.speakers, chat.chat_mode]);
  const rendered = useRegexDisplay(prepared, chat.regex_scripts, chat.chat_mode === 'group' ? chat.character.id : undefined);
  const display = (message: Message, position: number) => rendered?.get(message.id) ?? prepared[position]?.content ?? message.content;
  const acting = Boolean(generation);
  const streaming = acting && generation?.assistantId === current?.id;
  const rawDisplay = current ? display(current, index) : '';
  const beats = useMemo(() => splitStoryBeats(rawDisplay), [rawDisplay]);
  const canPage = Boolean(!streaming && chat.pacing_config?.vn_paragraph_paging && beats.length > 1);
  const pagingActive = canPage && !showFullBeat;
  const safeBeat = Math.min(beatIndex, Math.max(0, beats.length - 1));
  const isLastBeat = safeBeat >= beats.length - 1;
  const visibleText = pagingActive ? (beats[safeBeat] ?? rawDisplay) : rawDisplay;
  const select = (i: number) => setTarget(i === messages.length - 1 ? '' : messages[i]?.id ?? '');
  const swipes = current?.swipes.length ?? 0;

  useEffect(() => {
    if (streaming) return;
    setBeatIndex(0);
    setShowFullBeat(false);
  }, [current?.id, current?.active_swipe_index, rawDisplay, streaming]);

  useEffect(() => {
    if (dialogue.current) dialogue.current.scrollTop = 0;
  }, [current?.id, current?.active_swipe_index, beatIndex, showFullBeat]);

  useEffect(() => {
    if (gallery) restoreInterface.current?.focus();
    else if (wasGallery.current) hideInterface.current?.focus();
    wasGallery.current = gallery;
  }, [gallery]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (chatShortcutBlocked(event)) return;
      if ((event.key.toLowerCase() === 'h' || (gallery && event.key === 'Escape')) && !event.repeat) {
        event.preventDefault();
        setGallery(!gallery);
        return;
      }
      if (gallery || !pagingActive) return;
      if (event.key !== ' ' && event.key !== 'ArrowRight') return;
      const active = document.activeElement;
      if (event.key === ' ' && active?.closest('button, a, [role="button"], [role="menuitem"], [role="switch"]')) return;
      if (safeBeat >= beats.length - 1) return;
      event.preventDefault();
      setBeatIndex((value) => Math.min(beats.length - 1, value + 1));
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gallery, pagingActive, safeBeat, beats.length]);

  function handleDialogueClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (!pagingActive || isLastBeat) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) return;
    const targetNode = event.target;
    if (targetNode instanceof Element && targetNode.closest('a, button, input, textarea, select, summary, [role="button"]')) return;
    setBeatIndex((value) => Math.min(beats.length - 1, value + 1));
  }

  return <section className="vn-workspace" aria-label="视觉小说剧场">
    <div className={'vn-scene' + (gallery ? ' vn-gallery' : '')} style={{
      '--chat-blur': chat.visual_config.background_blur + 'px', '--chat-dim': chat.visual_config.background_dim * 100 + '%',
    } as CSSProperties}>
      {background && <img className="vn-backdrop" key={background} src={background} alt="" />}
      {!gallery && <div className="vn-shade" />}
      <div className="vn-header" hidden={gallery}>
        {showHud && !gallery && <div className="vn-hud-dock">
          <Suspense fallback={null}><StateHudPanel chat={chat} defaultOpen={false} /></Suspense>
        </div>}
        <div className="vn-corner"><AmbienceControls chat={chat} /></div>
      </div>
      <div className="vn-portrait-slot">
        {portrait && portraitItem ? <img className={'vn-portrait' + portraitFrameClass(chat.visual_config.portrait_frame, portraitItem)}
          key={portrait} src={portrait} alt={speaker.name} />
          : <Avatar name={speaker.name} path={speaker.avatar_path} className="vn-avatar" />}
      </div>
      {gallery && <button type="button" className="vn-gallery-restore" ref={restoreInterface} onClick={() => setGallery(false)}>
        <span>点击任意处或按 H 恢复对话</span>
      </button>}
      <div className={'vn-dialogue' + (currentCue ? ' is-scene-cue' : '')} hidden={gallery}>
        <div className="vn-dialogue-head">
          <strong className="vn-speaker">{current ? speakerName(chat, current) : chat.title}</strong>
          <div className="vn-dialogue-meta">
            {activeSceneCue && !currentCue && <Badge className="vn-scene-badge">✦ {activeSceneCue.summary}</Badge>}
            {current?.metadata?.trimmed === true && <Badge title="已回溯至最后一个完整句末标点">已修剪尾句</Badge>}
            {current && <span className="mono muted text-xs">{index + 1} / {messages.length}</span>}
          </div>
        </div>
        <div className={'vn-words' + (pagingActive && !isLastBeat ? ' is-advancing' : '')} ref={dialogue} onClick={handleDialogueClick}>
          {currentCue ? <p className="vn-cue-text">✦ {currentCue.summary}</p>
            : current && visibleText ? <Dialogue text={visibleText} />
            : streaming && generation ? <GenerationStatus generation={generation} /> : <p className="muted">输入一句话开启剧情。</p>}
        </div>
        {canPage && (
          <div className="vn-beat-bar" aria-label="分拍阅读控制">
            {pagingActive ? <>
              <span className="vn-beat-indicator mono text-xs">第 {safeBeat + 1} / {beats.length} 拍</span>
              <div className="vn-beat-controls">
                <Button size="sm" variant="ghost" disabled={safeBeat <= 0}
                  onClick={() => setBeatIndex((value) => Math.max(0, value - 1))}>上一拍</Button>
                {isLastBeat ? <>
                  <Button size="sm" variant="secondary" onClick={() => composer.current?.querySelector<HTMLTextAreaElement>('.composer-input')?.focus()}>去回复</Button>
                  <Button size="sm" variant="ghost" onClick={() => setBeatIndex(0)}>重看第 1 拍</Button>
                </> : <Button size="sm" variant="secondary"
                  onClick={() => setBeatIndex((value) => Math.min(beats.length - 1, value + 1))}>下一拍</Button>}
                <Button size="sm" variant="ghost" onClick={() => setShowFullBeat(true)}>显示全文</Button>
              </div>
            </> : <>
              <span className="vn-beat-indicator mono text-xs">共 {beats.length} 拍（全文）</span>
              <div className="vn-beat-controls">
                <Button size="sm" variant="ghost" onClick={() => setShowFullBeat(false)}>分拍阅读</Button>
              </div>
            </>}
          </div>
        )}
        <div className="vn-actions" aria-label="剧场控制">
          <div className="vn-action-group">
            <Tooltip label="上一轮"><Button variant="ghost" size="icon" aria-label="上一轮" disabled={index <= 0}
              onClick={() => select(index - 1)}><ChevronLeft /></Button></Tooltip>
            <Tooltip label="下一轮"><Button variant="ghost" size="icon" aria-label="下一轮" disabled={index < 0 || index >= messages.length - 1}
              onClick={() => select(index + 1)}><ChevronRight /></Button></Tooltip>
          </div>
          {current?.role === 'assistant' && <div className="vn-action-group">
            <Tooltip label="重生成本轮"><Button variant="ghost" size="icon" aria-label="重生成本轮" disabled={hasGeneration || !chat.provider || !chat.model}
              onClick={() => { setTarget(''); void useChat.getState().generate(chat.id, { mode: 'regenerate', targetMessageId: current.id }); }}><RefreshCw /></Button></Tooltip>
            {swipes > 1 && <>
              <Button size="icon" variant="ghost" aria-label="剧场上一抽卡版本" disabled={acting || busy}
                onClick={() => void run(() => useChat.getState().swipe(chat.id, current.id, (current.active_swipe_index + swipes - 1) % swipes))}><ChevronLeft /></Button>
              <span className="mono text-xs">{current.active_swipe_index + 1}/{swipes}</span>
              <Button size="icon" variant="ghost" aria-label="剧场下一抽卡版本" disabled={acting || busy}
                onClick={() => void run(() => useChat.getState().swipe(chat.id, current.id, (current.active_swipe_index + 1) % swipes))}><ChevronRight /></Button>
            </>}
          </div>}
          {current?.role === 'assistant' && <><SpeechButton chat={chat} message={current} />
            <IllustrationControls key={current.id + ':' + current.active_swipe_index} chat={chat} message={current} /></>}
          <Tooltip label="查看对话记录"><Button variant="ghost" size="icon" aria-label="查看对话记录" onClick={() => setRecords(true)}><FileText /></Button></Tooltip>
          <Tooltip label="隐藏界面（H）"><Button variant="ghost" size="icon" aria-label="隐藏界面" aria-keyshortcuts="H"
            ref={hideInterface} onClick={() => setGallery(true)}><EyeOff /></Button></Tooltip>
          <Tooltip label="退出剧场"><Button variant="ghost" size="icon" aria-label="退出剧场" disabled={acting || busy}
            onClick={() => void run(() => useChat.getState().patch(chat.id, { visual_config: { vn_mode: false } }))}><Theater /></Button></Tooltip>
        </div>
      </div>
    </div>
    <div ref={composer} hidden={gallery}><Composer chat={chat} /></div>
    <Dialog open={records} title="对话记录" onOpenChange={setRecords}>
      {records && <div className="stack">{messages.map((message, i) => <article className="panel stack" key={message.id}>
        <Button className="vn-record" onClick={() => { select(i); setRecords(false); }}>
          <strong>{speakerName(chat, message)}</strong><span className="mono">{i + 1}</span></Button>
        {display(message, i) && <Dialogue text={display(message, i)} />}
      </article>)}</div>}
    </Dialog>
  </section>;
}
