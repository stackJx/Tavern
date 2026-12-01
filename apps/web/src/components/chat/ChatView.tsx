import { ArrowDown, Cable, Download, Ellipsis, MessageSquare, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { stateEnabled } from '@tavern/shared/state-utils';
import type { ChatDetail } from '@tavern/shared';
import { toast } from 'sonner';
import { assetUrl } from '../../api/client';
import { chatsApi } from '../../api/chats';
import { useMedia } from '../../lib/use-media';
import { downloadFile, useAction } from '../../lib/actions';
import { usePlayer } from '../../stores/account.store';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Field } from '../Field';
import { Button, ConfirmDialog, Dialog, DropdownMenu, EmptyState, Input, Skeleton } from '../ui';
import type { Confirm } from '../ui';
import { useRegexDisplay } from '../regex/use-regex-display';
import { chosenPortrait, displayPath } from './chat-visuals';
import { Composer } from './Composer';
import { MessageBubble } from './MessageBubble';

const VisualNovelStage = lazy(() => import('./VisualNovelStage'));
const StateHudPanel = lazy(() => import('../state/StateHudPanel'));

function Transcript({ chat }: { chat: ChatDetail }) {
  const player = usePlayer();
  const { load, patch, generation, compact } = useChat();
  const desktop = useMedia('(min-width: 1280px)');
  const showMemory = useUI((state) => state.showMemory);
  const compacting = useChat((state) => state.compacting.has(chat.id));
  const { navigate, setQuickConnect } = useUI();
  const refresh = useCatalog((state) => state.refresh);
  const [confirm, setConfirm] = useState<Confirm>();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const [scrolled, setScrolled] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const anchor = useRef(true);
  const hudDock = useRef<HTMLDivElement>(null);
  const { busy, run } = useAction();
  const active = generation?.id === chat.id;
  const config = chat.character.state_config;
  const hud = stateEnabled(config, chat.state_enabled);
  const group = chat.chat_mode === 'group';
  const displayMessages = useMemo(() => displayPath(chat), [chat.messages, chat.character, chat.speakers, group]);
  const rendered = useRegexDisplay(displayMessages, chat.regex_scripts, group ? chat.character.id : undefined);
  const background = assetUrl(chat.visual_config.background_path);
  const portrait = desktop ? assetUrl(chosenPortrait(chat)) : undefined;
  const side = portrait && chat.visual_config.portrait_mode === 'side';

  function toBottom() {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }
  useLayoutEffect(() => { if (anchor.current) toBottom(); }, [chat.messages]);
  useEffect(() => {
    const node = transcript.current;
    if (!node) return;
    const observer = new ResizeObserver(() => { if (anchor.current) toBottom(); });
    observer.observe(node);
    if (hudDock.current) observer.observe(hudDock.current);
    return () => observer.disconnect();
  }, [hud, config.hud_position]);
  return <div className={'chat-workspace' + (background ? ' has-chat-background' : '') + (side ? ' has-side-portrait' : '')}>
    {background && <div className="chat-visual-background" aria-hidden="true" style={{
      '--chat-image': `url(${JSON.stringify(background)})`, '--chat-blur': chat.visual_config.background_blur + 'px',
      '--chat-dim': chat.visual_config.background_dim * 100 + '%',
    } as CSSProperties} />}
    {portrait && <img key={portrait} src={portrait} alt="" className={'chat-portrait' + (side ? ' portrait-side' : ' portrait-overlay')}
      aria-hidden="true" onError={(event) => { event.currentTarget.hidden = true; }} />}
    {hud && config.hud_position === 'top' && <div className="state-hud-dock" ref={hudDock}>
      <Suspense fallback={null}><StateHudPanel chat={chat} /></Suspense>
    </div>}
    <div className="chat-feed" ref={feed} onScroll={({ currentTarget: node }) => {
      anchor.current = node.scrollHeight - node.scrollTop - node.clientHeight < 36;
      setScrolled(!anchor.current);
    }}>
      <div ref={transcript} className="reading-column">
        <div className="chat-heading">
          <div><h1>{chat.title}</h1></div>
          <DropdownMenu trigger={<Button variant="ghost" size="icon" aria-label="会话操作"><Ellipsis /></Button>} items={[
            ...(player ? [] : ['markdown', 'txt', 'json'] as const).map((format) => ({
              label: '导出对话 · ' + (format === 'markdown' ? 'Markdown' : format.toUpperCase()), icon: <Download size={16} />,
              select: () => downloadFile(chatsApi.export(chat.id, format)),
            })),
            { label: '重命名会话', icon: <Pencil size={16} />, disabled: active, select: () => { setTitle(chat.title); setRenaming(true); } },
            { label: '删除会话', icon: <Trash2 size={16} />, disabled: active, danger: true, select: () => setConfirm({
              title: '删除会话？', description: `「${chat.title}」及其中的消息都会删除。`, action: async () => {
                await chatsApi.remove(chat.id);
                await refresh('chats');
                navigate('chats', useCatalog.getState().chats?.[0]?.id);
                toast.success('会话已删除');
              },
            }) },
          ]} />
        </div>
        {(!chat.provider || !chat.model) && <div className="notice provider-notice"><Cable size={19} aria-hidden="true" />
          <div><strong>{player ? '暂无可用模型' : '尚未配置可用模型'}</strong>{!player && <p>选择厂商并粘贴密钥，即可连接模型。</p>}</div>
          {!player && <Button variant="ghost" className="accent" onClick={() => setQuickConnect(true)}>快速接入模型</Button>}
        </div>}
        {chat.messages.length ? <div className="message-list">{chat.messages.map((message, index) => <Fragment key={message.id}>
          <MessageBubble chat={chat} message={message} displayContent={rendered?.get(message.id) ?? displayMessages[index].content} onConfirm={setConfirm} remove={async () => {
            await chatsApi.removeMessage(chat.id, message.id);
            await load(chat.id);
            await refresh('chats');
            toast.success('已删除这段剧情');
          }} />
          {chat.memory?.covered_until_message_id === message.id && chat.memory.summary.trim() && chat.memory_config.skip_compacted_history && <div className="memory-divider">
            <Button variant="ghost" size="sm" className="memory-divider-link" onClick={() => showMemory(desktop)}>
              <Sparkles /><span>以上 {chat.memory.covered_message_count} 条对话已压缩为剧情记忆
                <span className="mono">（约省 {chat.memory.saved_tokens >= 1000
                  ? (chat.memory.saved_tokens / 1000).toFixed(1) + 'K' : chat.memory.saved_tokens} tok）</span> · 查看</span>
            </Button>
            {chat.memory.is_stale && <Button variant="ghost" size="sm" disabled={compacting} className="memory-rebuild"
              onClick={() => { showMemory(desktop); void run(() => compact(chat.id, { force: true, fromScratch: true }), '剧情记忆已重压'); }}>
              较早对话已改 · 重压
            </Button>}
          </div>}
        </Fragment>)}</div> : <EmptyState icon={<MessageSquare />} title="对话从这里开始" description="在下方输入第一条消息。" />}
      </div>
    </div>
    {scrolled && <div className="scroll-anchor"><Button onClick={() => { anchor.current = true; toBottom(); setScrolled(false); }}><ArrowDown />回到底部</Button></div>}
    <Composer chat={chat} />
    <Dialog open={renaming} onOpenChange={setRenaming} title="重命名会话">
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (title.trim()) void run(async () => { await patch(chat.id, { title: title.trim() }); setRenaming(false); }, '会话已重命名');
      }}><Field label="会话标题">{(id) => <Input id={id} autoFocus required value={title} onChange={(event) => setTitle(event.target.value)} />}</Field>
        <div className="toolbar justify-end"><Button onClick={() => setRenaming(false)}>取消</Button><Button type="submit" variant="primary" loading={busy}>保存标题</Button></div></form>
    </Dialog>
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </div>;
}

export function ChatView({ id }: { id: string }) {
  const { detail, loading } = useChat();
  const { setNewChat, navigate } = useUI();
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
  return detail.visual_config.vn_mode ? <Suspense fallback={<Skeleton lines={3} />}>
    <VisualNovelStage key={id} chat={detail} />
  </Suspense> : <Transcript key={id} chat={detail} />;
}
