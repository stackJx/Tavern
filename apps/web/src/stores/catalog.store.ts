import { accountApi } from '../api/account';
import { useAccount } from './account.store';
import { create } from 'zustand';
import { charactersApi } from '../api/characters';
import { chatsApi } from '../api/chats';
import { lorebooksApi } from '../api/lorebooks';
import { personasApi } from '../api/personas';
import { presetsApi } from '../api/presets';
import { providersApi } from '../api/providers';
import { imageApi } from '../api/illustrations';
import { ttsApi } from '../api/tts';
import { reportError } from '../lib/actions';

const loaders = {
  models: accountApi.models, characters: charactersApi.list, chats: chatsApi.list, lorebooks: lorebooksApi.list,
  imageProviders: imageApi.providers, ttsProviders: ttsApi.list, personas: personasApi.list, presets: presetsApi.list, providers: providersApi.list,
};
type Key = keyof typeof loaders;
type Collections = { [K in Key]?: Awaited<ReturnType<(typeof loaders)[K]>> };
interface Catalog extends Collections {
  refresh: (...keys: Key[]) => Promise<void>;
}
const sequence = new Map<Key, number>();

export const useCatalog = create<Catalog>((set) => ({
  async refresh(...keys) {
    const player = useAccount.getState().account?.user?.role === 'player';
    const allowed: Key[] = player ? ['characters', 'chats', 'personas', 'models'] : (Object.keys(loaders) as Key[]).filter((key) => key !== 'models');
    keys = keys.length ? keys.filter((key) => allowed.includes(key)) : allowed;
    await Promise.all(keys.map(async (key) => {
      const current = (sequence.get(key) ?? 0) + 1;
      sequence.set(key, current);
      try {
        const result = await loaders[key]();
        if (sequence.get(key) === current) set({ [key]: result });
      } catch (error) {
        if (sequence.get(key) === current) {
          set((state) => ({ [key]: state[key] ?? [] }));
          reportError(error);
        }
      }
    }));
  },
}));
