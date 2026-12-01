import { GitBranch, Menu, Moon, PanelRight, Sun, Theater } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { useAction } from '../../lib/actions';
import { usePlayer } from '../../stores/account.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import { Avatar } from '../Avatar';
import { Button, Tooltip } from '../ui';
import { ChatModelMenu } from './ChatModelMenu';
import { navigation } from './Sidebar';

const BranchTreeDrawer = lazy(() => import('../chat/BranchTreeDrawer'));

export function TopBar({ desktop }: { desktop: boolean }) {
  const state = useUI();
  const player = usePlayer();
  const [treeChat, setTreeChat] = useState('');
  const detail = useChat((chat) => chat.detail);
  const chat = state.view === 'chats' && detail?.id === state.recordId ? detail : undefined;
  const { run, busy } = useAction();
  const patch = useChat((chat) => chat.patch);
  const generation = useChat((chat) => chat.generation);
  const theaterLabel = chat?.visual_config.vn_mode ? '切换阅读模式' : '进入剧场模式';
  const contextOpen = desktop ? state.contextDesktop : state.contextMobile;
  return <header className="topbar">
    <div className="topbar-start">
      <Button className="mobile-only" aria-label="打开导航" variant="ghost" size="icon" onClick={() => state.setLeft(true)}><Menu /></Button>
      {chat && <Avatar name={chat.character.name} path={chat.character.avatar_path} />}
      <div className="topbar-title" title={chat?.character.name}>{chat?.character.name ?? navigation.find((item) => item.view === state.view)?.label}</div>
      {chat && <ChatModelMenu chat={chat} />}
    </div>
    <div className="topbar-controls">
      {chat?.has_branches && <Tooltip label="分支图">
        <Button size="icon" variant="ghost" aria-label="分支图" onClick={() => setTreeChat(chat.id)}><GitBranch /></Button>
      </Tooltip>}
      {chat && !player && <Tooltip label={theaterLabel}><Button variant="ghost" size="icon" aria-label={theaterLabel}
        aria-pressed={chat.visual_config.vn_mode} disabled={busy || generation?.id === chat.id}
        onClick={() => void run(() => patch(chat.id, { visual_config: { vn_mode: !chat.visual_config.vn_mode } }))}><Theater /></Button></Tooltip>}
      <Tooltip label={state.theme === 'dark' ? '切换浅色主题' : '切换深色主题'}>
        <Button size="icon" variant="ghost" aria-label={state.theme === 'dark' ? '切换浅色主题' : '切换深色主题'} onClick={state.toggleTheme}>
          {state.theme === 'dark' ? <Sun /> : <Moon />}
        </Button>
      </Tooltip>
      {chat && !player && <Tooltip label={contextOpen ? '收起会话设置' : '打开会话设置'}>
        <Button size="icon" variant="ghost" aria-expanded={contextOpen} aria-label={contextOpen ? '收起会话设置' : '打开会话设置'}
          onClick={() => state.setContext(!contextOpen, desktop)}><PanelRight /></Button>
      </Tooltip>}
    </div>
    {chat?.has_branches && treeChat === chat.id && <Suspense fallback={null}>
      <BranchTreeDrawer chatId={chat.id} open close={() => setTreeChat('')} />
    </Suspense>}
  </header>;
}
