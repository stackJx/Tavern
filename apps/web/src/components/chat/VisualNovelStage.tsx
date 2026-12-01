import type { ChatDetail, Message } from '@tavern/shared';
import { ChevronLeft, ChevronRight, FileText, RefreshCw, Square, Theater, Volume2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { assetUrl } from '../../api/client';
import { useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { speechProvider, useSpeech } from '../../stores/speech.store';
import { Avatar } from '../Avatar';
import { IllustrationControls, illustrationsFor } from '../illustrations/IllustrationControls';
import { useRegexDisplay } from '../regex/use-regex-display';
import { Button, Dialog, Tooltip } from '../ui';
import { AmbienceControls } from './AmbienceControls';
import { activeSpeaker, chosenPortrait, displayPath } from './chat-visuals';
import { Composer } from './Composer';

const Markdown = lazy(() => import('./Markdown'));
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
  const label = status === 'ready' ? '播放语音' : status ? '停止朗读' : '朗读台词';
  if (!provider || !message.content.trim()) return null;
  return <Tooltip label={label}><Button size="icon" variant="ghost" aria-label={label} onClick={() => void useSpeech.getState().play(key, {
    chatId: chat.id, messageId: message.id, text: message.content.slice(0, 8000), speak_mode: config?.speak_mode ?? 'all', provider, config,
  })}>{status && status !== 'ready' ? <Square /> : <Volume2 />}</Button></Tooltip>;
}

function speakerName(chat: ChatDetail, message: Message) {
  if (message.role === 'user') return chat.persona?.name ?? 'User';
  if (message.role === 'system') return '系统';
  return activeSpeaker(chat, message)?.name ?? (typeof message.metadata.speaker === 'string' ? message.metadata.speaker : chat.character.name);
}

export default function VisualNovelStage({ chat }: { chat: ChatDetail }) {
  const { generation, generate, swipe, patch } = useChat();
  const { busy, run } = useAction();
  const [target, setTarget] = useState('');
  const [records, setRecords] = useState(false);
  const dialogue = useRef<HTMLDivElement>(null);
  const messages = chat.messages;
  const currentIndex = target ? messages.findIndex(({ id }) => id === target) : -1;
  const index = currentIndex >= 0 ? currentIndex : messages.length - 1;
  const current = messages[index];
  const speaker = current?.role === 'assistant' ? activeSpeaker(chat, current) ?? chat.character : chat.character;
  const latestArt = useMemo(() => {
    for (let i = index; i >= 0; i--) {
      const art = illustrationsFor(chat, messages[i]).at(-1);
      if (art) return art;
    }
  }, [chat.illustrations, messages, index]);
  const background = assetUrl(latestArt?.asset_path ?? chat.visual_config.background_path);
  const portrait = assetUrl(chosenPortrait({ ...chat, character: speaker }, true, current));
  const prepared = useMemo(() => displayPath(chat), [chat.messages, chat.character, chat.speakers, chat.chat_mode]);
  const rendered = useRegexDisplay(prepared, chat.regex_scripts, chat.chat_mode === 'group' ? chat.character.id : undefined);
  const display = (message: Message, position: number) => rendered?.get(message.id) ?? prepared[position]?.content ?? message.content;
  const acting = generation?.id === chat.id;
  const streaming = acting && generation?.assistantId === current?.id;
  const select = (i: number) => setTarget(i === messages.length - 1 ? '' : messages[i]?.id ?? '');
  const swipes = current?.swipes.length ?? 0;
  useEffect(() => { if (dialogue.current) dialogue.current.scrollTop = 0; }, [current?.id, current?.active_swipe_index]);

  return <section className="vn-workspace" aria-label="视觉小说剧场">
    <div className="vn-scene">
      {background && <img className="vn-backdrop" key={background} src={background} alt="" />}
      <div className="vn-shade" />
      <div className="vn-corner"><AmbienceControls chat={chat} /></div>
      <div className="vn-portrait-slot">
        {portrait ? <img className="vn-portrait" key={portrait} src={portrait} alt={speaker.name} />
          : <Avatar name={speaker.name} path={speaker.avatar_path} className="vn-avatar" />}
      </div>
      <div className="vn-dialogue">
        <div className="vn-dialogue-head">
          <strong className="vn-speaker">{current ? speakerName(chat, current) : chat.title}</strong>
          {current && <span className="mono muted text-xs">{index + 1} / {messages.length}</span>}
        </div>
        <div className="vn-words" ref={dialogue}>
          {current && display(current, index) ? <Dialogue text={display(current, index)} />
            : <p className="muted">{streaming ? '正在生成台词…' : '输入一句话开启剧情。'}</p>}
        </div>
        <div className="vn-actions" aria-label="剧场控制">
          <div className="vn-action-group">
            <Tooltip label="上一轮"><Button variant="ghost" size="icon" aria-label="上一轮" disabled={index <= 0}
              onClick={() => select(index - 1)}><ChevronLeft /></Button></Tooltip>
            <Tooltip label="下一轮"><Button variant="ghost" size="icon" aria-label="下一轮" disabled={index < 0 || index >= messages.length - 1}
              onClick={() => select(index + 1)}><ChevronRight /></Button></Tooltip>
          </div>
          {current?.role === 'assistant' && <div className="vn-action-group">
            <Tooltip label="重生成本轮"><Button variant="ghost" size="icon" aria-label="重生成本轮" disabled={Boolean(generation) || !chat.provider || !chat.model}
              onClick={() => { setTarget(''); void generate(chat.id, { mode: 'regenerate', targetMessageId: current.id }); }}><RefreshCw /></Button></Tooltip>
            {swipes > 1 && <>
              <Button size="icon" variant="ghost" aria-label="剧场上一抽卡版本" disabled={acting || busy}
                onClick={() => void run(() => swipe(chat.id, current.id, (current.active_swipe_index + swipes - 1) % swipes))}><ChevronLeft /></Button>
              <span className="mono text-xs">{current.active_swipe_index + 1}/{swipes}</span>
              <Button size="icon" variant="ghost" aria-label="剧场下一抽卡版本" disabled={acting || busy}
                onClick={() => void run(() => swipe(chat.id, current.id, (current.active_swipe_index + 1) % swipes))}><ChevronRight /></Button>
            </>}
          </div>}
          {current?.role === 'assistant' && <><SpeechButton chat={chat} message={current} />
            <IllustrationControls key={current.id + ':' + current.active_swipe_index} chat={chat} message={current} /></>}
          <Tooltip label="查看对话记录"><Button variant="ghost" size="icon" aria-label="查看对话记录" onClick={() => setRecords(true)}><FileText /></Button></Tooltip>
          <Tooltip label="退出剧场"><Button variant="ghost" size="icon" aria-label="退出剧场" disabled={acting || busy}
            onClick={() => void run(() => patch(chat.id, { visual_config: { vn_mode: false } }))}><Theater /></Button></Tooltip>
        </div>
      </div>
    </div>
    <Composer chat={chat} />
    <Dialog open={records} title="对话记录" onOpenChange={setRecords}>
      <div className="stack">{messages.map((message, i) => <article className="panel stack" key={message.id}>
        <Button className="vn-record" onClick={() => { select(i); setRecords(false); }}>
          <strong>{speakerName(chat, message)}</strong><span className="mono">{i + 1}</span></Button>
        {display(message, i) && <Dialogue text={display(message, i)} />}
      </article>)}</div>
    </Dialog>
  </section>;
}
