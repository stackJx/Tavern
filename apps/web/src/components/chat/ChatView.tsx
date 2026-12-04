import { ArrowDown, Cable, Download, Ellipsis, MessageSquare, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { stateEnabled } from '@tavern/shared/state-utils';
import type { Chat, ChatDetail } from '@tavern/shared';
import { toast } from 'sonner';
import { assetUrl } from '../../api/client';
import { chatsApi } from '../../api/chats';
import { useMedia } from '../../lib/use-media';
import { downloadFile, reportError, useAction } from '../../lib/actions';
import { usePlayer } from '../../stores/account.store';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Button, ConfirmDialog, DropdownMenu, EmptyState, Skeleton } from '../ui';
import type { Confirm } from '../ui';
import { useRegexDisplay } from '../regex/use-regex-display';
import { chosenPortrait, displayPath, portraitFrameClass } from './chat-visuals';
import { chatShortcutBlocked } from './chat-shortcuts';
import { Composer } from './Composer';
import { MessageBubble } from './MessageBubble';

const VisualNovelStage = lazy(() => import('./VisualNovelStage'));
const StateHudPanel = lazy(() => import('../state/StateHudPanel'));

type ChatAction = (chat: Pick<Chat, 'id' | 'title'>) => void;
type ChatActions = { onRename: ChatAction; onDelete: ChatAction };

function Transcript({ chat, onDelete, onRename }: { chat: ChatDetail } & ChatActions) {
  const player = usePlayer();
  const desktop = useMedia('(min-width: 1280px)');
  const showMemory = useUI((state) => state.showMemory);
  const compacting = useChat((state) => state.compacting.has(chat.id));
  const active = useChat((state) => state.generation?.id === chat.id);
  const setQuickConnect = useUI((state) => state.setQuickConnect);
  const [confirm, setConfirm] = useState<Confirm>();
  const [scrolled, setScrolled] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const anchor = useRef(true);
  const scrollPosition = useRef({ top: 0, height: 0 });
  const touchY = useRef<number>(undefined);
  const swiping = useRef(false);
  const hudDock = useRef<HTMLDivElement>(null);
  const { run } = useAction();
  const config = chat.character.state_config;
  const hud = stateEnabled(config, chat.state_enabled);
  const group = chat.chat_mode === 'group';
  const displayMessages = useMemo(() => displayPath(chat), [chat.messages, chat.character, chat.speakers, group]);
  const rendered = useRegexDisplay(displayMessages, chat.regex_scripts, group ? chat.character.id : undefined);
  const background = assetUrl(chat.visual_config.background_path);
  const portraitItem = desktop ? chosenPortrait(chat) : undefined;
  const portrait = assetUrl(portraitItem?.path);
  const side = portrait && chat.visual_config.portrait_mode === 'side';
  const latestAssistant = chat.messages.findLast(({ role }) => role === 'assistant');

  function toBottom() {
    const node = feed.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    scrollPosition.current = { top: node.scrollTop, height: node.scrollHeight };
  }
  function releaseAnchor() {
    if (!anchor.current) return;
    anchor.current = false;
    setScrolled(true);
  }
  useLayoutEffect(() => { if (anchor.current) toBottom(); }, [chat.messages]);
  useEffect(() => {
    const node = transcript.current;
    if (!node) return;
    const observer = new ResizeObserver(() => { if (anchor.current) toBottom(); });
    observer.observe(node);
    if (feed.current) observer.observe(feed.current);
    if (hudDock.current) observer.observe(hudDock.current);
    return () => observer.disconnect();
  }, [hud, config.hud_position]);
  useEffect(() => {
    if (!latestAssistant || latestAssistant.swipes.length < 2) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.repeat || chatShortcutBlocked(event) || swiping.current || useChat.getState().generation?.id === chat.id) return;
      const { id, swipes, active_swipe_index } = latestAssistant!;
      event.preventDefault();
      const offset = event.key === 'ArrowLeft' ? -1 : 1;
      swiping.current = true;
      void useChat.getState().swipe(chat.id, id, (active_swipe_index + offset + swipes.length) % swipes.length)
        .catch(reportError).finally(() => { swiping.current = false; });
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [chat.id, latestAssistant]);
  const removeMessage = useCallback(async (messageId: string) => {
    await chatsApi.removeMessage(chat.id, messageId);
    await useChat.getState().load(chat.id);
    await useCatalog.getState().refresh('chats');
    toast.success('已删除这段剧情');
  }, [chat.id]);
  return <div className={'chat-workspace' + (background ? ' has-chat-background' : '') + (side ? ' has-side-portrait' : '')}>
    {background && <div className="chat-visual-background" aria-hidden="true" style={{
      '--chat-image': `url(${JSON.stringify(background)})`, '--chat-blur': chat.visual_config.background_blur + 'px',
      '--chat-dim': chat.visual_config.background_dim * 100 + '%',
    } as CSSProperties} />}
    {portrait && portraitItem && <img key={portrait} src={portrait} alt="" className={'chat-portrait' + (side ? ' portrait-side' : ' portrait-overlay') + portraitFrameClass(chat.visual_config.portrait_frame, portraitItem)}
      aria-hidden="true" onError={(event) => { event.currentTarget.hidden = true; }} />}
    {hud && config.hud_position === 'top' && <div className="state-hud-dock" ref={hudDock}>
      <Suspense fallback={null}><StateHudPanel chat={chat} /></Suspense>
    </div>}
    <div className="chat-feed" ref={feed}
      onWheel={({ deltaY, currentTarget }) => { if (deltaY < 0 && currentTarget.scrollTop > 0) releaseAnchor(); }}
      onTouchStart={({ touches }) => { touchY.current = touches[0]?.clientY; }}
      onTouchMove={({ touches, currentTarget }) => {
        const y = touches[0]?.clientY;
        if (y !== undefined && touchY.current !== undefined && y - touchY.current > 4 && currentTarget.scrollTop > 0) releaseAnchor();
      }}
      onScroll={({ currentTarget: node }) => {
        const previous = scrollPosition.current;
        scrollPosition.current = { top: node.scrollTop, height: node.scrollHeight };
        if (node.scrollHeight - node.scrollTop - node.clientHeight < 36) {
          anchor.current = true;
          setScrolled(false);
        } else if (node.scrollHeight === previous.height && node.scrollTop < previous.top) releaseAnchor();
      }}>
      <div ref={transcript} className="reading-column">
        <div className="chat-heading">
          <div><h1>{chat.title}</h1></div>
          <DropdownMenu trigger={<Button variant="ghost" size="icon" aria-label="会话操作"><Ellipsis /></Button>} items={[
            ...(player ? [] : ['markdown', 'txt', 'json'] as const).map((format) => ({
              label: '导出对话 · ' + (format === 'markdown' ? 'Markdown' : format.toUpperCase()), icon: <Download size={16} />,
              select: () => downloadFile(chatsApi.export(chat.id, format)),
            })),
            { label: '重命名会话', icon: <Pencil size={16} />, disabled: active, select: () => onRename(chat) },
            { label: '删除会话', icon: <Trash2 size={16} />, disabled: active, danger: true, select: () => onDelete(chat) },
          ]} />
        </div>
        {(!chat.provider || !chat.model) && <div className="notice provider-notice"><Cable size={19} aria-hidden="true" />
          <div><strong>{player ? '暂无可用模型' : '尚未配置可用模型'}</strong>{!player && <p>选择厂商并粘贴密钥，即可连接模型。</p>}</div>
          {!player && <Button variant="ghost" className="accent" onClick={() => setQuickConnect(true)}>快速接入模型</Button>}
        </div>}
        {chat.messages.length ? <div className="message-list">{chat.messages.map((message, index) => <Fragment key={message.id}>
          <MessageBubble chat={chat} message={message} latestAssistant={latestAssistant?.id === message.id}
            displayContent={rendered?.get(message.id) ?? displayMessages[index].content} onConfirm={setConfirm} remove={removeMessage}
            isLatest={index === chat.messages.length - 1} isOnlyMessage={chat.messages.length === 1} />
          {chat.memory?.covered_until_message_id === message.id && chat.memory.summary.trim() && chat.memory_config.skip_compacted_history && <div className="memory-divider">
            <Button variant="ghost" size="sm" className="memory-divider-link" onClick={() => showMemory(desktop)}>
              <Sparkles /><span>以上 {chat.memory.covered_message_count} 条对话已压缩为剧情记忆
                <span className="mono">（约省 {chat.memory.saved_tokens >= 1000
                  ? (chat.memory.saved_tokens / 1000).toFixed(1) + 'K' : chat.memory.saved_tokens} tok）</span> · 查看</span>
            </Button>
            {chat.memory.is_stale && <Button variant="ghost" size="sm" disabled={compacting} className="memory-rebuild"
              onClick={() => { showMemory(desktop); void run(() => useChat.getState().compact(chat.id, { force: true, fromScratch: true }), '剧情记忆已重压'); }}>
              较早对话已改 · 重压
            </Button>}
          </div>}
        </Fragment>)}</div> : <EmptyState icon={<MessageSquare />} title="对话从这里开始" description="在下方输入第一条消息。" />}
      </div>
    </div>
    {scrolled && <div className="scroll-anchor"><Button onClick={() => { anchor.current = true; toBottom(); setScrolled(false); }}><ArrowDown />回到底部</Button></div>}
    <Composer chat={chat} />
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </div>;
}

export function ChatView({ id, ...actions }: { id: string } & ChatActions) {
  const detail = useChat((state) => state.detail);
  const loading = useChat((state) => state.loading);
  const preview = useChat((state) => state.visualPreviews[id]);
  const setNewChat = useUI((state) => state.setNewChat);
  const navigate = useUI((state) => state.navigate);
  const chats = useCatalog((state) => state.chats);
  if (id && loading) return <div className="reading-column w-full"><Skeleton lines={6} /></div>;
  if (!id || detail?.id !== id) return <div className="chat-welcome">
    <div className="welcome-content">
      <div className="welcome-mark" aria-hidden="true"><MessageSquare size={30} strokeWidth={1.4} /></div>
      <h1>{id ? '找不到这场对话' : '开始一场对话'}</h1>
      <p>{id ? '它可能已删除，或暂时无法加载。' : '选一个角色开始故事，也可以回到上次停下的地方。'}</p>
      <div className="toolbar justify-center">
        <Button variant="primary" onClick={() => setNewChat(true)}><Plus />新建对话</Button>
        {chats?.[0] && <Button onClick={() => navigate('chats', chats[0].id)}>继续最近会话</Button>}
      </div>
    </div>
  </div>;
  const chat = preview ? { ...detail, visual_config: { ...detail.visual_config, ...preview } } : detail;
  return chat.visual_config.vn_mode ? <Suspense fallback={<Skeleton lines={3} />}>
    <VisualNovelStage key={id} chat={chat} />
  </Suspense> : <Transcript key={id} chat={chat} {...actions} />;
}
