import { Activity, BookOpen, BookOpenText, Cable, CircleUserRound, Ellipsis, GalleryVerticalEnd, LogOut, Headphones, Image, Lamp, MessageCircle, MessagesSquare, PanelLeftClose, PanelLeftOpen, Pencil, Plus, Regex, Settings2, Shield, Trash2 } from 'lucide-react';
import type { Chat } from '@tavern/shared';
import { useEffect, useState } from 'react';
import { accountApi } from '../../api/account';
import { diagnosticsApi } from '../../api/diagnostics';
import { useAction } from '../../lib/actions';
import { DIAGNOSTICS_CHANGED_EVENT } from '../../lib/diagnostics';
import { useAccount, usePlayer } from '../../stores/account.store';
import { useCatalog } from '../../stores/catalog.store';
import { useChat } from '../../stores/chat.store';
import { useUI } from '../../stores/ui.store';
import type { View } from '../../stores/ui.store';
import { BatchControls, SelectForBatch, useBatchSelection } from '../ui/BatchManagement';
import { Badge, Button, DropdownMenu, Skeleton, Tooltip } from '../ui';

export const navigation = [
  { view: 'chats', label: '对话', icon: MessagesSquare },
  { view: 'characters', label: '角色库', icon: GalleryVerticalEnd },
  { view: 'providers', label: '模型接入', icon: Cable },
  { view: 'lorebooks', label: '世界书', icon: BookOpenText },
  { view: 'presets', label: '提示词预设', icon: Settings2 },
  { view: 'regex', label: '正则规则', icon: Regex },
  { view: 'personas', label: '用户人设', icon: CircleUserRound },
  { view: 'tts', label: '语音朗读（TTS）', icon: Headphones },
  { view: 'media', label: '生图与回忆检索', icon: Image },
] as const satisfies ReadonlyArray<{ view: View; label: string; icon: typeof BookOpen }>;

export function Sidebar({ compact, mobile = false, onDelete, onRename, onBatchDelete, batchResetVersion }: {
  compact?: boolean; mobile?: boolean;
  onDelete: (chat: Pick<Chat, 'id' | 'title'>) => void;
  onRename: (chat: Pick<Chat, 'id' | 'title'>) => void;
  onBatchDelete: (ids: string[]) => void;
  batchResetVersion: number;
}) {
  const view = useUI((state) => state.view);
  const recordId = useUI((state) => state.recordId);
  const { navigate, toggleCollapse, setNewChat, setLeft, setSystemSettings } = useUI.getState();
  const player = usePlayer();
  const account = useAccount((state) => state.account);
  const action = useAction();
  const primary = player ? [
    navigation[0], { ...navigation[1], label: '角色大厅' },
    { view: 'personas' as const, label: '我的个人人设', icon: CircleUserRound },
  ] : navigation.slice(0, 2);
  const settings = navigation.slice(2);
  const chats = useCatalog((state) => state.chats);
  const batch = useBatchSelection(chats?.map(({ id }) => id) ?? [], batchResetVersion);
  const generating = useChat((state) => state.generation?.id);
  const [openDiagnostics, setOpenDiagnostics] = useState(0);

  useEffect(() => {
    if (player) {
      setOpenDiagnostics(0);
      return;
    }
    let cancelled = false;
    function refreshCount() {
      void diagnosticsApi.listEvents({ resolved: 'open', limit: 1 })
        .then((res) => { if (!cancelled) setOpenDiagnostics(res.openCount); })
        .catch(() => {});
    }
    refreshCount();
    window.addEventListener(DIAGNOSTICS_CHANGED_EVENT, refreshCount);
    return () => {
      cancelled = true;
      window.removeEventListener(DIAGNOSTICS_CHANGED_EVENT, refreshCount);
    };
  }, [player]);

  return <div className="sidebar-content">
    {!mobile && <div className="sidebar-brand">
      <span className="brand-mark"><Lamp size={19} aria-hidden="true" /></span>
      <span className="brand-wordmark">AI 酒馆</span>
      <Tooltip label={compact ? '展开侧栏' : '折叠侧栏'}>
        <Button className="sidebar-collapse" size="icon" variant="ghost" aria-label={compact ? '展开侧栏' : '折叠侧栏'} onClick={toggleCollapse}>
          {compact ? <PanelLeftOpen /> : <PanelLeftClose />}
        </Button>
      </Tooltip>
    </div>}
    <Button variant="primary" className="sidebar-primary" aria-label="新建对话" onClick={() => { setLeft(false); setNewChat(true); }}>
      <Plus aria-hidden="true" /><span>新建对话</span>
    </Button>
    <nav className="sidebar-group" aria-label="工作区">
      {primary.map(({ view: key, label, icon: Icon }) => <Tooltip key={key} label={label}>
        <Button className="nav-item" variant="ghost" aria-label={label} aria-current={view === key ? 'page' : undefined}
          onClick={() => navigate(key, key === 'chats' ? (view === 'chats' && recordId ? recordId : chats?.[0]?.id) : undefined)}>
          <Icon aria-hidden="true" /><span>{label}</span>
        </Button>
      </Tooltip>)}
    </nav>
    <div className="recent-area">
      <div className="management-heading">
        <div className="sidebar-label">近期会话</div>
        {!!chats?.length && <Button variant="ghost" size="sm" aria-pressed={batch.enabled} onClick={batch.toggle}>批量管理</Button>}
      </div>
      <div className="recent-list">
        {!chats ? <Skeleton /> : chats.length ? chats.map((chat) => <div key={chat.id} className={'recent-row' + (batch.enabled ? ' managing' : '')}>
          {batch.enabled && <SelectForBatch label={chat.title} selected={batch.ids.includes(chat.id)} onChange={() => batch.select(chat.id)} />}
          <Button variant="ghost" className="recent-item"
            aria-current={view === 'chats' && recordId === chat.id ? 'page' : undefined} title={chat.title}
            onClick={() => navigate('chats', chat.id)}>
            <MessageCircle aria-hidden="true" /><span>{chat.title}</span>
          </Button>
          {!batch.enabled && <DropdownMenu trigger={<Button variant="ghost" size="icon" aria-label={`${chat.title}的会话操作`}><Ellipsis /></Button>} items={[
            { label: '重命名会话', icon: <Pencil size={16} />, disabled: generating === chat.id, select: () => onRename(chat) },
            { label: '删除会话', icon: <Trash2 size={16} />, disabled: generating === chat.id, danger: true, select: () => onDelete(chat) },
          ]} />}
        </div>) : <p className="px-2 py-2 muted text-sm">暂无会话</p>}
      </div>
      {!!chats?.length && <BatchControls selection={batch} onDelete={onBatchDelete} />}
    </div>
    {!player && <nav className="sidebar-settings sidebar-group" aria-label="工作台设置">
      <div className="sidebar-label">工作台设置</div>
      {settings.map(({ view: key, label, icon: Icon }) => <Tooltip key={key} label={label}>
        <Button className="nav-item" variant="ghost" aria-label={label} aria-current={view === key ? 'page' : undefined} onClick={() => navigate(key)}>
          <Icon aria-hidden="true" /><span>{label}</span>
        </Button>
      </Tooltip>)}
      <Tooltip label="诊断与性能"><Button className="nav-item" variant="ghost" aria-label="诊断与性能"
        aria-current={view === 'diagnostics' ? 'page' : undefined} onClick={() => navigate('diagnostics')}>
        <Activity aria-hidden="true" /><span>诊断与性能</span>
        {openDiagnostics > 0 && <Badge variant="danger" className="sidebar-badge">{openDiagnostics > 99 ? '99+' : openDiagnostics}</Badge>}
      </Button></Tooltip>
      <Tooltip label="安全与备份"><Button className="nav-item" variant="ghost" aria-label="安全与备份"
        onClick={() => setSystemSettings(true)}><Shield aria-hidden="true" /><span>安全与备份</span></Button></Tooltip>
      {account?.user?.role === 'admin' && <Tooltip label="运营管理"><Button className="nav-item" variant="ghost" aria-label="运营管理"
        aria-current={view === 'admin' ? 'page' : undefined} onClick={() => navigate('admin')}><Shield /><span>运营管理</span></Button></Tooltip>}
    </nav>}
    {account?.user && <section className="account-footer stack" aria-label="当前账号">
      <strong className="account-label" title={account.user.display_name}>{account.user.display_name}</strong>
      {player && account.quota && <Badge className="account-quota" variant="accent" aria-label="今日剩余额度">
        今日剩 {Math.max(0, account.quota.daily_message_limit - account.quota.messages_used)} 条 · {Math.max(0, account.quota.daily_token_limit - account.quota.tokens_used).toLocaleString()} tok
      </Badge>}
      <Tooltip label="退出登录"><Button className="nav-item" variant="ghost" aria-label="退出登录" loading={action.busy}
        onClick={() => void action.run(async () => { await accountApi.logout(); window.location.replace('/'); })}><LogOut /><span>退出登录</span></Button></Tooltip>
    </section>}
  </div>;
}
