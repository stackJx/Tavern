import { parseSceneCueMeta } from '@tavern/shared';
import { BookMarked, Brain, ChevronLeft, ChevronRight, Clock, Copy, Ellipsis, GitBranch, Maximize2, Minimize2, Pencil, RefreshCw, Scissors, Sparkles, Square, Trash2, Volume2, WandSparkles } from 'lucide-react';
import { cleanForSpeech } from '@tavern/shared/speech-text';
import { lazy, memo, Suspense, useEffect, useState } from 'react';
import type { ChatDetail, Message, RegenerateHint } from '@tavern/shared';
import { chatsApi } from '../../api/chats';
import { stripStateBlock } from '@tavern/shared/state-utils';
import { IllustrationControls } from '../illustrations/IllustrationControls';
import { copyText, useAction } from '../../lib/actions';
import { usePlayer } from '../../stores/account.store';
import { useCatalog } from '../../stores/catalog.store';
import { useUI } from '../../stores/ui.store';
import { speechProvider, useSpeech } from '../../stores/speech.store';
import { optimisticAssistantId, optimisticUserId, useChat } from '../../stores/chat.store';
import { GenerationStatus } from './GenerationStatus';
import { Avatar } from '../Avatar';
import { Badge, Button, Collapsible, DropdownMenu, Textarea, Tooltip } from '../ui';
import type { Confirm } from '../ui';
const VaultEditor = lazy(() => import('../vault/VaultEditor'));
const Markdown = lazy(() => import('./Markdown'));

function MessageBubbleImpl({ chat, message, latestAssistant, displayContent = message.content, onConfirm, remove, isLatest, isOnlyMessage }: {
  chat: ChatDetail; message: Message; latestAssistant: boolean; displayContent?: string; onConfirm: (confirm: Confirm) => void;
  remove: (messageId: string) => Promise<void>; isLatest?: boolean; isOnlyMessage?: boolean;
}) {
  const player = usePlayer();
  const acting = useChat((state) => state.generation?.id === chat.id);
  const hasGeneration = useChat((state) => Boolean(state.generation));
  const activeGeneration = useChat((state) => state.generation?.id === chat.id && state.generation.assistantId === message.id ? state.generation : undefined);
  const navigate = useUI((state) => state.navigate);
  const refresh = useCatalog((state) => state.refresh);
  const { run, busy } = useAction();
  const [remember, setRemember] = useState(false);
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState(message.content);
  const flowing = Boolean(activeGeneration);
  const optimistic = message.id === optimisticUserId || message.id === optimisticAssistantId;
  const user = message.role === 'user';
  const isAssistant = message.role === 'assistant';
  const latest = isLatest ?? (chat.messages.at(-1)?.id === message.id);
  const onlyMessage = isOnlyMessage ?? (chat.messages.length === 1);
  const canRewrite = Boolean(isAssistant && chat.provider && chat.model);
  const rewrite = (hint: RegenerateHint) => void useChat.getState().generate(chat.id, { mode: 'regenerate', targetMessageId: message.id, hint });
  const rewrites = [
    { label: '去 AI 味重写', icon: <Sparkles size={15} />, disabled: hasGeneration, select: () => rewrite('natural') },
    { label: '精简重写', icon: <Minimize2 size={15} />, disabled: hasGeneration, select: () => rewrite('shorter') },
    { label: '放慢一拍', icon: <Clock size={15} />, disabled: hasGeneration, select: () => rewrite('slower') },
    { label: '展开细节', icon: <Maximize2 size={15} />, disabled: hasGeneration, select: () => rewrite('more_detail') },
  ];
  const swipes = message.swipes.length;
  const branch = message.branch;
  const model = typeof message.metadata.model === 'string' ? message.metadata.model : '';
  const reasoning = typeof message.metadata.reasoning === 'string' ? message.metadata.reasoning : '';
  const reasoningBudgetExhausted = !flowing && Boolean(reasoning) && !stripStateBlock(displayContent).trim()
    && typeof message.metadata.finishReason === 'string'
    && /^(length|max_tokens|max_output_tokens)$/i.test(message.metadata.finishReason);
  const greetingIndex = message.metadata.greetingIndex;
  const greetingCount = chat.character.alternate_greetings.length + 1;
  const mayChooseGreeting = typeof greetingIndex === 'number' && onlyMessage && greetingCount > 1 && swipes <= 1 && !branch;
  const speaker = chat.chat_mode === 'group' && message.speaker_character_id ? chat.speakers?.[message.speaker_character_id] : chat.character;
  const recordedName = typeof message.metadata.speaker === 'string' ? message.metadata.speaker : '已离场角色';
  const name = user ? chat.persona?.name || 'User' : isAssistant ? speaker?.name ?? recordedName : 'System';
  const avatar = user ? chat.persona?.avatar_path : speaker?.avatar_path;
  const voiceConfig = speaker?.voice_config;
  const providers = useCatalog((state) => state.ttsProviders);
  const provider = isAssistant ? speechProvider(providers, voiceConfig) : undefined;
  const [mode, setMode] = useState<'all' | 'dialogue_only'>();
  const speakMode = mode ?? voiceConfig?.speak_mode ?? 'dialogue_only';
  const speechKey = chat.id + ':' + message.id + ':' + message.active_swipe_index + ':' + message.updated_at;
  const playback = useSpeech((state) => state.key === speechKey ? state.status : undefined);
  const emotion = useSpeech((state) => state.key === speechKey ? state.emotion : undefined);
  useEffect(() => () => useSpeech.getState().stop(speechKey), [speechKey]);
  const speechAction = playback === 'ready' ? '播放语音' : playback ? '停止朗读'
    : speakMode === 'dialogue_only' ? '朗读台词' : '朗读全文';
  const speechLabel = playback && emotion ? speechAction + ' · 情绪：' + emotion : speechAction;

  function changeGreeting(index: number) {
    void run(() => useChat.getState().edit(chat.id, message.id, { greetingIndex: (index + greetingCount) % greetingCount }));
  }
  const cue = message.role === 'system' ? parseSceneCueMeta(message.metadata) : undefined;
  return <article className={'message ' + (cue ? 'message-scene-cue' : user ? 'message-user' : 'message-assistant')} aria-label={name + '的消息'}>
    {cue ? <div className="scene-cue-heading"><div className="scene-cue-pill"><Badge>{cue.label}</Badge><strong>{cue.summary}</strong>
      {cue.targetSpeakerName && <span className="muted text-xs">{cue.targetSpeakerName}</span>}
      <time dateTime={message.created_at}>{new Date(message.created_at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</time>
    </div></div> : <div className="message-byline"><Avatar name={name} path={avatar} className="message-avatar" />
      <strong>{name}</strong><time dateTime={message.created_at}>{new Date(message.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
      {swipes > 1 && model && <Badge className="message-model" title={model}>{model}</Badge>}
      {flowing && <Badge variant="accent">生成中</Badge>}
      {message.metadata.trimmed === true && <Badge title="已回溯至最后一个完整句末标点">已修剪尾句</Badge>}
      {message.metadata.status === 'aborted' && <Badge>已停止</Badge>}
      {message.metadata.status === 'error' && <Badge variant="warning">生成中断</Badge>}
    </div>}
    {(!cue || editing) && <div className="message-content">
      {reasoning && <Collapsible className="reasoning" label="思考过程" icon={<Brain size={17} />}><Suspense fallback={<p className="pre-wrap">{reasoning}</p>}><Markdown>{reasoning}</Markdown></Suspense></Collapsible>}
      {reasoningBudgetExhausted && <p className="muted text-sm" role="status">输出额度已耗在思考上，尚未生成正文。请提高预设最大输出 Token，或在模型接入中关闭思考后重试。</p>}
      {editing ? <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        void run(async () => { await useChat.getState().edit(chat.id, message.id, { content }); setEditing(false); }, '消息已保存');
      }}><Textarea autoFocus aria-label="编辑消息正文" value={content} onChange={(event) => setContent(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setEditing(false); } }} />
        <div className="toolbar">
          <Button onClick={() => setEditing(false)}>取消</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={acting}>保存消息</Button>
          {user && !latest && <Button variant="secondary" disabled={hasGeneration || !content.trim() || !chat.provider || !chat.model}
            onClick={() => { setEditing(false); void useChat.getState().generate(chat.id, { mode: 'send', parentMessageId: message.parent_id, content }); }}>
            <GitBranch />从这里新开分支发送</Button>}
        </div></form>
      : displayContent ? <Suspense fallback={<p className="pre-wrap">{displayContent}</p>}><Markdown>{displayContent}</Markdown></Suspense> : flowing && activeGeneration ? <GenerationStatus generation={activeGeneration} />
        : mayChooseGreeting ? <p className="muted text-sm">这条开场白为空</p> : null}
    </div>}
    {!player && !editing && !optimistic && isAssistant && <IllustrationControls chat={chat} message={message} thumbnails />}
    {!editing && !optimistic && latestAssistant && canRewrite && !hasGeneration
      && (message.metadata.trimmed === true || Array.from(cleanForSpeech(displayContent)).length > 900)
      && <Button size="sm" variant="ghost" className="message-rewrite-hint" onClick={() => rewrite('shorter')}>
        <Minimize2 />觉得太长或跳步？一键精简重写
      </Button>}
    {remember && <Suspense fallback={null}><VaultEditor title="收藏为永久回忆" close={() => setRemember(false)}
      initial={{ character_id: message.speaker_character_id && chat.speakers?.[message.speaker_character_id]
          ? message.speaker_character_id : chat.character_id, source_chat_id: chat.id, source_message_id: message.id,
        title: stripStateBlock(message.content).trim().split('\n')[0].slice(0, 42) || '剧情回忆',
        content: stripStateBlock(message.content).trim().slice(0, 4000),
        scope: chat.vault_config.inherit_character_vault ? 'character' : 'chat' }} /></Suspense>}
    {!editing && !optimistic && <div className="message-actions">
      {!cue && <Tooltip label="复制消息"><Button variant="ghost" size="icon" aria-label="复制消息" disabled={!message.content} onClick={() => void run(() => copyText(message.content), '已复制消息')}><Copy /></Button></Tooltip>}
      {provider && <Tooltip label={speechLabel}>
        <Button variant="ghost" size="icon" aria-label={speechLabel} disabled={!message.content || flowing} onClick={() => {
          if (playback && playback !== 'ready') { useSpeech.getState().stop(speechKey); return; }
          void useSpeech.getState().play(speechKey, {
            text: message.content.slice(0, 8000), chatId: chat.id, messageId: message.id,
            speak_mode: speakMode, provider, config: voiceConfig,
          });
        }}>{playback && playback !== 'ready' ? <Square /> : <Volume2 />}</Button>
      </Tooltip>}
      {(!player || message.role !== 'system') && <Tooltip label="编辑消息"><Button variant="ghost" size="icon" disabled={acting} aria-label="编辑消息" onClick={() => { setContent(cue?.summary ?? message.content); setEditing(true); }}><Pencil /></Button></Tooltip>}
      {isAssistant && <Tooltip label={latest ? '再刷一版' : '重生成并分叉'}>
        <Button variant="ghost" size="icon" aria-label={latest ? '再刷一版' : '重生成并分叉'} disabled={!chat.model || !chat.provider || hasGeneration}
          onClick={() => void useChat.getState().generate(chat.id, { mode: 'regenerate', targetMessageId: message.id })}><RefreshCw /></Button>
      </Tooltip>}
      {latestAssistant && canRewrite && <DropdownMenu
        trigger={<Button variant="ghost" size="sm" aria-label="快捷重写" disabled={hasGeneration}><WandSparkles />重写</Button>}
        items={rewrites} />}
      <Tooltip label="从此处截断"><Button variant="ghost" size="icon" disabled={acting} aria-label="从此处截断" onClick={() => onConfirm({
        title: '删除这段剧情？', description: '此消息和由它延伸的后代消息都会删除。', action: () => remove(message.id),
      })}><Scissors /></Button></Tooltip>
      <DropdownMenu trigger={<Button variant="ghost" size="icon" aria-label="更多消息操作" disabled={acting}><Ellipsis /></Button>} items={[
        ...(canRewrite && !latestAssistant ? rewrites : []),
        ...(!player && !cue ? [{ label: '收藏为永久回忆', icon: <BookMarked size={15} />, select: () => setRemember(true) }] : []),
        { label: '从此处另存为新会话', icon: <Copy size={15} />, select: () => void run(async () => {
          const copy = await chatsApi.cloneBranch(chat.id, message.id);
          useChat.getState().setDetail(copy);
          navigate('chats', copy.id);
          await refresh('chats');
        }, '已另存为新会话') },
        ...(provider ? [{ label: speakMode === 'all' ? '切换为仅读台词' : '切换为朗读全文', icon: <Volume2 size={15} />, select: () => {
          useSpeech.getState().stop(speechKey);
          setMode(speakMode === 'all' ? 'dialogue_only' : 'all');
        } }] : []),
        ...(swipes > 1 ? [{ label: '删除当前抽卡版本', icon: <Trash2 size={15} />, danger: true, select: () => onConfirm({
          title: '删除当前抽卡版本？', description: '此楼层会保留其余版本。', label: '删除版本',
          action: () => useChat.getState().swipe(chat.id, message.id, message.active_swipe_index, true),
        }) }] : []),
      ]} />
      {swipes > 1 && <div className="message-pager" aria-label="抽卡版本">
        <Button variant="ghost" size="icon" aria-label="上一抽卡版本" disabled={busy || acting}
          onClick={() => void run(() => useChat.getState().swipe(chat.id, message.id, (message.active_swipe_index + swipes - 1) % swipes))}><ChevronLeft /></Button>
        <span className="mono">{message.active_swipe_index + 1} / {swipes}</span>
        <Button variant="ghost" size="icon" aria-label="下一抽卡版本" disabled={busy || acting}
          onClick={() => void run(() => useChat.getState().swipe(chat.id, message.id, (message.active_swipe_index + 1) % swipes))}><ChevronRight /></Button>
      </div>}
      {branch && branch.count > 1 && <div className="message-pager branch-pager" aria-label="剧情分支">
        <Button variant="ghost" size="icon" aria-label="上一剧情分支" disabled={busy || acting}
          onClick={() => void run(() => useChat.getState().switchBranch(chat.id, branch.siblingIds[(branch.index + branch.count - 1) % branch.count]))}><ChevronLeft /></Button>
        <span className="mono">分支 {branch.index + 1} / {branch.count}</span>
        <Button variant="ghost" size="icon" aria-label="下一剧情分支" disabled={busy || acting}
          onClick={() => void run(() => useChat.getState().switchBranch(chat.id, branch.siblingIds[(branch.index + 1) % branch.count]))}><ChevronRight /></Button>
      </div>}
      {mayChooseGreeting && <div className="greeting-switch">
        <Button variant="ghost" size="icon" disabled={acting || busy} aria-label="上一条开场白" onClick={() => changeGreeting(greetingIndex - 1)}><ChevronLeft /></Button>
        <span className="mono muted">{greetingIndex + 1} / {greetingCount}</span>
        <Button variant="ghost" size="icon" disabled={acting || busy} aria-label="下一条开场白" onClick={() => changeGreeting(greetingIndex + 1)}><ChevronRight /></Button>
      </div>}
    </div>}
  </article>;
}

export const MessageBubble = memo(MessageBubbleImpl, (a, b) =>
  a.message === b.message && a.displayContent === b.displayContent && a.latestAssistant === b.latestAssistant
  && a.isLatest === b.isLatest && a.isOnlyMessage === b.isOnlyMessage && a.onConfirm === b.onConfirm && a.remove === b.remove
  && a.chat.id === b.chat.id && a.chat.chat_mode === b.chat.chat_mode && a.chat.provider === b.chat.provider && a.chat.model === b.chat.model
  && a.chat.character === b.chat.character && a.chat.character_id === b.chat.character_id && a.chat.persona === b.chat.persona
  && a.chat.speakers === b.chat.speakers && a.chat.vault_config === b.chat.vault_config && a.chat.illustrations === b.chat.illustrations
  && (a.isLatest !== undefined || a.chat.messages.at(-1)?.id === b.chat.messages.at(-1)?.id)
  && (a.isOnlyMessage !== undefined || (a.chat.messages.length === 1) === (b.chat.messages.length === 1)));
