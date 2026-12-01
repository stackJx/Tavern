import { create } from 'zustand';
import { accountApi } from '../api/account';
import type { AccountStatus } from '../api/account';

type State = { account?: AccountStatus; setAccount: (account: AccountStatus) => void; refreshQuota: () => void };
export const useAccount = create<State>((set, get) => ({
  setAccount: (account) => set({ account }),
  refreshQuota() {
    const current = get().account;
    if (current?.user?.role !== 'player') return;
    void accountApi.quota().then((quota) => {
      const latest = get().account;
      if (latest?.user && latest.user.id === current.user?.id) set({ account: { ...latest, quota } });
    }).catch(() => {});
  },
}));
export const usePlayer = () => useAccount((state) => state.account?.user?.role === 'player');
