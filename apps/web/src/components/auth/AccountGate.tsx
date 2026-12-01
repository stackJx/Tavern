import { lazy, Suspense, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { accountApi } from '../../api/account';
import { ApiError } from '../../api/client';
import { authStatusEvent } from '../../api/system';
import { useAccount } from '../../stores/account.store';
import { AuthGate } from '../settings/AuthGate';
import { Button, Skeleton } from '../ui';

const AuthPage = lazy(() => import('./AuthPage'));
const loading = <main className="auth-screen"><div className="auth-panel"><Skeleton lines={2} /></div></main>;
export function AccountGate({ children }: { children: ReactNode }) {
  const { account, setAccount } = useAccount();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    function load() {
      void accountApi.me(abort.signal).then((value) => { if (!abort.signal.aborted) { setAccount(value); setError(''); } })
        .catch((failure: unknown) => {
          if (abort.signal.aborted) return;
          if (failure instanceof ApiError && failure.code === 'ACCOUNT_DISABLED') {
            setAccount({ mode: 'cloud', needsAdminSetup: false, user: null, quota: null });
          } else setError('暂时无法连接酒馆服务。');
        });
    }
    load();
    const invalidate = () => { if (useAccount.getState().account?.mode === 'cloud') window.location.replace('/'); };
    window.addEventListener(authStatusEvent, invalidate);
    return () => { abort.abort(); window.removeEventListener(authStatusEvent, invalidate); };
  }, [setAccount, retry]);

  if (error) return <main className="auth-screen"><div className="auth-panel stack">
    <p role="alert">{error}</p><Button onClick={() => { setError(''); setRetry((i) => i + 1); }}>重新连接</Button>
  </div></main>;
  if (!account) return loading;
  if (account.mode === 'local') return <AuthGate>{children}</AuthGate>;
  if (!account.user) return <Suspense fallback={loading}><AuthPage setup={account.needsAdminSetup} success={setAccount} /></Suspense>;
  return children;
}
