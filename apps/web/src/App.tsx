import { connectImageJobs } from './stores/image-jobs.store';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { toast, Toaster } from 'sonner';
import type { Chat } from '@tavern/shared';
import { ContextDrawer } from './components/layout/ContextDrawer';
import { NewChatDialog } from './components/layout/NewChatDialog';
import { Sidebar } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { Button, ConfirmDialog, Dialog, Drawer, Input, Skeleton, TooltipProvider } from './components/ui';
import { Field } from './components/Field';
import { reportBatchDelete } from './components/ui/BatchManagement';
import { useAction } from './lib/actions';
import { useMedia } from './lib/use-media';
import { useAccount, usePlayer } from './stores/account.store';
import { useAmbience } from './stores/ambience.store';
import { useCatalog } from './stores/catalog.store';
import { useChat } from './stores/chat.store';
import { initialTheme, useUI } from './stores/ui.store';

const PromptInspectorModal = lazy(() => import('./components/chat/PromptInspectorModal').then((module) => ({ default: module.PromptInspectorModal })));
const QuickConnectModal = lazy(() => import('./components/providers/QuickConnectModal').then((module) => ({ default: module.QuickConnectModal })));
const ChatView = lazy(() => import('./components/chat/ChatView').then((module) => ({ default: module.ChatView })));
const SystemSettingsModal = lazy(() => import('./components/settings/SystemSettingsModal'));
const views = {
  admin: lazy(() => import('./components/admin/AdminConsole')),
  characters: lazy(() => import('./components/characters/CharacterLibrary')),
  diagnostics: lazy(() => import('./components/diagnostics/DiagnosticsView')),
  lorebooks: lazy(() => import('./components/lorebooks/LorebookManager')),
  presets: lazy(() => import('./components/presets/PresetManager')),
  providers: lazy(() => import('./components/providers/ProviderSettings')),
  regex: lazy(() => import('./components/regex/RegexManager')),
  media: lazy(() => import('./components/illustrations/MediaSettings')),
  tts: lazy(() => import('./components/tts/VoiceSettings')),
  personas: lazy(() => import('./components/personas/PersonaManager')),
};

document.documentElement.dataset.theme = initialTheme;

export function App() {
  const account = useAccount(state=>state.account);
  useEffect(()=>{if(account && account.user?.role !== 'player') return connectImageJobs();},[account?.mode,account?.user?.id,account?.user?.role]);
  const { view, recordId, theme, collapsed, leftOpen, inspector, quickConnect, systemSettings } = useUI(useShallow((state) => ({
    view: state.view, recordId: state.recordId, theme: state.theme, collapsed: state.collapsed, leftOpen: state.leftOpen,
    inspector: state.inspector, quickConnect: state.quickConnect, systemSettings: state.systemSettings,
  })));
  const { setLeft, setInspector } = useUI.getState();
  const player = usePlayer();
  const cloudAdmin = useAccount((state) => state.account?.user?.role === 'admin');
  const allowed = (view !== 'admin' || cloudAdmin) && (!player || ['chats', 'characters', 'personas'].includes(view));
  const detail = useChat((state) => state.detail);
  const { load } = useChat.getState();
  type ChatTarget = Pick<Chat, 'id' | 'title'>;
  const [deleting, setDeleting] = useState<{ ids: string[]; title?: string }>();
  const [batchResetVersion, setBatchResetVersion] = useState(0);
  const [renaming, setRenaming] = useState<ChatTarget>();
  const renameAction = useAction();
  const requestDelete = useCallback((chat: ChatTarget) => setDeleting({ ids: [chat.id], title: chat.title }), []);
  const requestBatch = useCallback((ids: string[]) => setDeleting({ ids }), []);
  const actions = useMemo(() => ({ onDelete: requestDelete, onRename: setRenaming }), [requestDelete]);

  const refresh = useCatalog((state) => state.refresh);
  const recent = useCatalog((state) => state.chats);
  const desktop = useMedia('(min-width: 1280px)');
  const mobile = useMedia('(max-width: 767px)');
  const chat = view === 'chats' && detail?.id === recordId ? detail : undefined;

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { if (!allowed) useUI.getState().navigate('characters', '', true); }, [allowed]);
  useEffect(() => {
    const path = chat?.visual_config.ambience_path;
    useAmbience.getState().sync(chat && path ? { chatId: chat.id, path, volume: chat.visual_config.ambience_volume } : undefined);
  }, [chat?.id, chat?.visual_config.ambience_path, chat?.visual_config.ambience_volume]);
  useEffect(() => { if (view === 'chats') void load(recordId); }, [view, recordId, load]);
  useEffect(() => {
    if (view === 'chats' && !recordId && recent?.[0]) {
      useUI.getState().navigate('chats', recent[0].id, true);
    }
  }, [view, recordId, recent]);
  useEffect(() => {
    if (!chat || player) return;
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'i') {
        event.preventDefault();
        setInspector(!useUI.getState().inspector);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chat?.id, setInspector, player]);

  const opening = view === 'chats' && !recordId;
  const View = !allowed ? views.characters : opening && recent?.length === 0 ? views.characters : view === 'chats' ? null : views[view];
  const waiting = opening && (!recent || recent.length > 0);
  return <TooltipProvider>
    <div className="app-shell">
      <aside className={'sidebar' + (collapsed ? ' is-collapsed' : '')} aria-label="侧栏"><Sidebar compact={collapsed} {...actions} onBatchDelete={requestBatch} batchResetVersion={batchResetVersion} /></aside>
      <main className="workspace">
        <TopBar desktop={desktop} {...actions} />
        {waiting ? <div className="view-container"><Skeleton lines={5} /></div>
          : View ? <Suspense fallback={<div className="view-container"><Skeleton lines={5} /></div>}>
            {opening ? <views.characters id="" stage /> : <View id={recordId} />}
          </Suspense> : <Suspense fallback={<div className="view-container"><Skeleton lines={4} /></div>}><ChatView id={recordId} {...actions} /></Suspense>}
      </main>
      {chat && !player && <ContextDrawer chat={chat} desktop={desktop} />}
    </div>
    {mobile && <Drawer side="left" className="mobile-nav" open={leftOpen} onOpenChange={setLeft} title="AI 酒馆"><Sidebar mobile {...actions} onBatchDelete={requestBatch} batchResetVersion={batchResetVersion} /></Drawer>}
    <Dialog open={Boolean(renaming)} onOpenChange={(open) => { if (!open && !renameAction.busy) setRenaming(undefined); }} title="重命名会话">
      {renaming && <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (!renaming.title.trim()) return;
        void renameAction.run(async () => {
          await useChat.getState().patch(renaming.id, { title: renaming.title.trim() });
          setRenaming(undefined);
        }, '会话已重命名');
      }}>
        <Field label="会话标题">{(id) => <Input id={id} autoFocus required value={renaming.title}
          onChange={(event) => setRenaming({ ...renaming, title: event.target.value })} />}</Field>
        <div className="toolbar justify-end"><Button disabled={renameAction.busy} onClick={() => setRenaming(undefined)}>取消</Button>
          <Button variant="primary" type="submit" loading={renameAction.busy}>保存标题</Button></div>
      </form>}
    </Dialog>
    <ConfirmDialog confirm={deleting && {
      title: '删除会话？',
      description: deleting.title ? `「${deleting.title}」及其中的消息将被永久删除。`
        : `将永久删除选中的 ${deleting.ids.length} 场会话及其中的消息。`,
      action: async () => {
        if (deleting.title) {
          await useChat.getState().remove(deleting.ids[0]);
          toast.success('会话已删除');
        } else {
          const result = await useChat.getState().batchRemove(deleting.ids);
          setBatchResetVersion((version) => version + 1);
          reportBatchDelete(result);
        }
      },
    }} onClose={() => setDeleting(undefined)} />
    <NewChatDialog />
    {!player && quickConnect && <Suspense fallback={null}><QuickConnectModal /></Suspense>}
    {!player && systemSettings && <Suspense fallback={null}><SystemSettingsModal /></Suspense>}
    {chat && !player && inspector && <Suspense fallback={null}><PromptInspectorModal id={chat.id} /></Suspense>}
    <Toaster position="bottom-right" theme={theme} richColors />
  </TooltipProvider>;
}
