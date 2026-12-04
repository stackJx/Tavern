import { ImageJobCenter } from './ImageJobCenter';
import { Ellipsis, Gauge, GitBranch, Menu, Moon, PanelRight, Pencil, Sun, Theater, Trash2 } from 'lucide-react';
import type { Chat } from '@tavern/shared';
import { lazy, Suspense, useState } from 'react';
import { useAction } from '../../lib/actions';
import { useMedia } from '../../lib/use-media';
import { usePlayer } from '../../stores/account.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Avatar } from '../Avatar';
import { PacingControls } from '../chat/PacingControls';
import { Button, Dialog, DropdownMenu, Tooltip } from '../ui';
import { ChatModelMenu } from './ChatModelMenu';
import { navigation } from './Sidebar';

const BranchTreeDrawer = lazy(() => import('../chat/BranchTreeDrawer'));

export function TopBar({ desktop, onRename, onDelete }: {
  desktop: boolean; onRename: (chat: Pick<Chat, 'id' | 'title'>) => void; onDelete: (chat: Pick<Chat, 'id' | 'title'>) => void;
}) {
  const view = useUI((ui) => ui.view);
  const recordId = useUI((ui) => ui.recordId);
  const theme = useUI((ui) => ui.theme);
  const contextDesktop = useUI((ui) => ui.contextDesktop);
  const contextMobile = useUI((ui) => ui.contextMobile);
  const { setLeft, toggleTheme, setContext } = useUI.getState();
  const mobile = useMedia('(max-width: 767px)');
  const player = usePlayer();
  const [treeChat, setTreeChat] = useState('');
  const [pacingOpen, setPacingOpen] = useState(false);
  const detail = useChat((chat) => chat.detail);
  const chat = view === 'chats' && detail?.id === recordId ? detail : undefined;
  const { run, busy } = useAction();
  const patch = useChat((chat) => chat.patch);
  const generationId = useChat((chat) => chat.generation?.id);
  const theaterLabel = chat?.visual_config.vn_mode ? '切换阅读模式' : '进入剧场模式';
  const contextOpen = desktop ? contextDesktop : contextMobile;
  return <header className="topbar">
    <div className="topbar-start">
      <Button className="mobile-only" aria-label="打开导航" variant="ghost" size="icon" onClick={() => setLeft(true)}><Menu /></Button>
      {chat && <Avatar name={chat.character.name} path={chat.character.avatar_path} />}
      <div className="topbar-title" title={chat?.character.name}>{chat?.character.name ?? navigation.find((item) => item.view === view)?.label}</div>
      {chat && <ChatModelMenu chat={chat} />}
    </div>
    <div className="topbar-controls">
      {!player && <ImageJobCenter />}
      {chat && mobile && <DropdownMenu trigger={<Button size="icon" variant="ghost" aria-label="管理当前会话"><Ellipsis /></Button>} items={[
        { label: '重命名会话', icon: <Pencil size={16} />, disabled: generationId === chat.id, select: () => onRename(chat) },
        { label: '删除当前会话', icon: <Trash2 size={16} />, disabled: generationId === chat.id, danger: true, select: () => onDelete(chat) },
      ]} />}
      {chat?.has_branches && <Tooltip label="分支图">
        <Button size="icon" variant="ghost" aria-label="分支图" onClick={() => setTreeChat(chat.id)}><GitBranch /></Button>
      </Tooltip>}
      {chat && <Tooltip label="节奏与篇幅">
        <Button size="icon" variant="ghost" aria-label="节奏与篇幅" aria-expanded={pacingOpen} onClick={() => setPacingOpen(true)}><Gauge /></Button>
      </Tooltip>}
      {chat && !player && <Tooltip label={theaterLabel}><Button variant="ghost" size="icon" aria-label={theaterLabel}
        aria-pressed={chat.visual_config.vn_mode} disabled={busy || generationId === chat.id}
        onClick={() => void run(() => patch(chat.id, { visual_config: { vn_mode: !chat.visual_config.vn_mode } }))}><Theater /></Button></Tooltip>}
      <Tooltip label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}>
        <Button size="icon" variant="ghost" aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'} onClick={toggleTheme}>
          {theme === 'dark' ? <Sun /> : <Moon />}
        </Button>
      </Tooltip>
      {chat && !player && <Tooltip label={contextOpen ? '收起会话设置' : '打开会话设置'}>
        <Button size="icon" variant="ghost" aria-expanded={contextOpen} aria-label={contextOpen ? '收起会话设置' : '打开会话设置'}
          onClick={() => setContext(!contextOpen, desktop)}><PanelRight /></Button>
      </Tooltip>}
    </div>
    {chat?.has_branches && treeChat === chat.id && <Suspense fallback={null}>
      <BranchTreeDrawer chatId={chat.id} open close={() => setTreeChat('')} />
    </Suspense>}
    {chat && <Dialog open={pacingOpen} onOpenChange={setPacingOpen} title="节奏与篇幅" description="调节推进节奏、回复篇幅与防抢话规则">
      <PacingControls chat={chat} />
    </Dialog>}
  </header>;
}
