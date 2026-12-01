import { Lamp, LockKeyhole } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { AuthStatus } from '@tavern/shared';
import { announceAuth, authStatusEvent, systemApi } from '../../api/system';
import { Field } from '../Field';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Skeleton } from '../ui/EmptyState';

export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>();
  const [passcode, setPasscode] = useState('');
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const update = (event: Event) => {
      setMessage('');
      setStatus((event as CustomEvent<AuthStatus>).detail);
    };
    window.addEventListener(authStatusEvent, update);
    void systemApi.status(controller.signal).then((next) => { if (!controller.signal.aborted) setStatus(next); }).catch(() => {
      if (!controller.signal.aborted) setMessage('暂时无法连接酒馆服务。');
    });
    return () => { controller.abort(); window.removeEventListener(authStatusEvent, update); };
  }, [retry]);

  if (status && (!status.enabled || status.authenticated)) return children;
  return <main className="auth-screen">
    {!status ? <div className="auth-panel stack">{message ? <>
      <p role="alert">{message}</p><Button onClick={() => { setMessage(''); setRetry((value) => value + 1); }}>重新连接</Button>
    </> : <Skeleton lines={2} />}</div>
      : <form className="auth-panel stack" onSubmit={async (event) => {
        event.preventDefault();
        if (working || !passcode) return;
        setWorking(true);
        setMessage('');
        try {
          announceAuth(await systemApi.login(passcode));
          setPasscode('');
        } catch (error) {
          setMessage(error instanceof Error && error.message.includes('Too many')
            ? '尝试过多，请稍后重试。' : '无法解锁，请检查访问口令。');
        } finally { setWorking(false); }
      }}>
        <span className="brand-mark"><Lamp size={21} aria-hidden="true" /></span>
        <div><h1>解锁 AI 酒馆</h1><p className="muted">输入访问口令以继续。</p></div>
        <Field label="访问口令">{(id) => <Input id={id} type="password" autoComplete="current-password" autoFocus required maxLength={128}
          value={passcode} onChange={(event) => setPasscode(event.target.value)} />}</Field>
        {message && <p className="auth-error" role="alert">{message}</p>}
        <Button variant="primary" type="submit" loading={working}><LockKeyhole />解锁</Button>
      </form>}
  </main>;
}
