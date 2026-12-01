import { lazy, Suspense, useEffect } from 'react';
import { Toaster } from 'sonner';
import { ContextDrawer } from './components/layout/ContextDrawer';
import { NewChatDialog } from './components/layout/NewChatDialog';
import { Sidebar } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { Drawer, Skeleton, TooltipProvider } from './components/ui';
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
  const { view, recordId, theme, collapsed, leftOpen, setLeft, setInspector, systemSettings } = useUI();
  const player = usePlayer();
  const inspector = useUI((state) => state.inspector);
  const quickConnect = useUI((state) => state.quickConnect);
  const cloudAdmin = useAccount((state) => state.account?.user?.role === 'admin');
  const allowed = (view !== 'admin' || cloudAdmin) && (!player || ['chats', 'characters', 'personas'].includes(view));
  const { load, detail } = useChat();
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
      <aside className={'sidebar' + (collapsed ? ' is-collapsed' : '')} aria-label="侧栏"><Sidebar compact={collapsed} /></aside>
      <main className="workspace">
        <TopBar desktop={desktop} />
        {waiting ? <div className="view-container"><Skeleton lines={5} /></div>
          : View ? <Suspense fallback={<div className="view-container"><Skeleton lines={5} /></div>}>
            {opening ? <views.characters id="" stage /> : <View id={recordId} />}
          </Suspense> : <Suspense fallback={<div className="view-container"><Skeleton lines={4} /></div>}><ChatView id={recordId} /></Suspense>}
      </main>
      {chat && !player && <ContextDrawer chat={chat} desktop={desktop} />}
    </div>
    {mobile && <Drawer side="left" className="mobile-nav" open={leftOpen} onOpenChange={setLeft} title="AI 酒馆"><Sidebar mobile /></Drawer>}
    <NewChatDialog />
    {!player && quickConnect && <Suspense fallback={null}><QuickConnectModal /></Suspense>}
    {!player && systemSettings && <Suspense fallback={null}><SystemSettingsModal /></Suspense>}
    {chat && !player && inspector && <Suspense fallback={null}><PromptInspectorModal id={chat.id} /></Suspense>}
    <Toaster position="bottom-right" theme={theme} richColors />
  </TooltipProvider>;
}
