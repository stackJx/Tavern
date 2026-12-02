import { create } from 'zustand';
import { addBreadcrumb } from '../lib/diagnostics';

export type View = 'chats' | 'characters' | 'lorebooks' | 'presets' | 'personas' | 'providers' | 'regex' | 'tts' | 'media' | 'diagnostics' | 'admin';
const views: readonly View[] = ['chats', 'characters', 'lorebooks', 'presets', 'personas', 'providers', 'regex', 'tts', 'media', 'diagnostics', 'admin'];
const paths: Record<View, string> = { chats: '/', characters: '/characters', lorebooks: '/lorebooks', presets: '/presets', personas: '/personas', providers: '/providers', regex: '/regex', tts: '/tts', media: '/media', diagnostics: '/diagnostics', admin: '/admin' };
function readRoute() {
  const [view, ...rest] = location.pathname.split('/').filter(Boolean);
  return { view: views.find((entry) => entry === view) ?? 'chats' as View, recordId: rest[0] ?? '' };
}
export type Theme = 'dark' | 'light';
export const initialTheme: Theme = localStorage.getItem('tavern.theme') === 'light' ? 'light' : 'dark';

interface UIState {
  view: View;
  recordId: string;
  characterTab?: 'art';
  theme: Theme;
  leftOpen: boolean;
  collapsed: boolean;
  contextDesktop: boolean;
  contextMobile: boolean;
  inspector: boolean;
  newChat: boolean;
  quickConnect: boolean;
  memoryFocus: number;
  systemSettings: boolean;
  sendShortcut: 'enter' | 'modifier';
  navigate: (view: View, recordId?: string, replace?: boolean, characterTab?: 'art') => void;
  toggleTheme: () => void;
  setLeft: (open: boolean) => void;
  toggleCollapse: () => void;
  setContext: (open: boolean, desktop: boolean) => void;
  setInspector: (open: boolean) => void;
  setSystemSettings: (open: boolean) => void;
  showMemory: (desktop: boolean) => void;
  setQuickConnect: (open: boolean) => void;
  setNewChat: (open: boolean) => void;
  setShortcut: (shortcut: UIState['sendShortcut']) => void;
}

export const useUI = create<UIState>((set) => ({
  ...readRoute(), theme: initialTheme, leftOpen: false, collapsed: false,
  contextDesktop: false, contextMobile: false, inspector: false, newChat: false, quickConnect: false, memoryFocus: 0, systemSettings: false,
  sendShortcut: localStorage.getItem('tavern.sendShortcut') === 'modifier' ? 'modifier' : 'enter',
  navigate(view, recordId = '', replace = false, characterTab) {
    const path = recordId ? (view === 'chats' ? '/chats' : paths[view]) + '/' + encodeURIComponent(recordId) : paths[view];
    if (location.pathname !== path) {
      if (replace) history.replaceState(null, '', path);
      else history.pushState(null, '', path);
    }
    addBreadcrumb({ type: 'nav', label: '切换到 ' + view, detail: recordId ? 'record' : '' });
    set({ view, recordId, characterTab, leftOpen: false, contextMobile: false, inspector: false, memoryFocus: 0 });
  },
  toggleTheme: () => set(({ theme }) => {
    const next = theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('tavern.theme', next);
    document.documentElement.dataset.theme = next;
    return { theme: next };
  }),
  setLeft: (leftOpen) => set({ leftOpen }),
  toggleCollapse: () => set(({ collapsed }) => ({ collapsed: !collapsed })),
  setContext: (open, desktop) => set(desktop ? { contextDesktop: open } : { contextMobile: open }),
  setInspector: (inspector) => set({ inspector }),
  setSystemSettings: (systemSettings) => set({ systemSettings, leftOpen: false }),
  showMemory: (desktop) => set((state) => ({
    ...(desktop ? { contextDesktop: true } : { contextMobile: true }), memoryFocus: state.memoryFocus + 1,
  })),
  setQuickConnect: (quickConnect) => set({ quickConnect }),
  setNewChat: (newChat) => set({ newChat }),
  setShortcut: (sendShortcut) => {
    localStorage.setItem('tavern.sendShortcut', sendShortcut);
    set({ sendShortcut });
  },
}));
window.addEventListener('popstate', () => useUI.setState({ ...readRoute(), characterTab: undefined, leftOpen: false, contextMobile: false, inspector: false, memoryFocus: 0 }));
