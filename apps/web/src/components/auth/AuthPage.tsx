import { Lamp, LockKeyhole } from 'lucide-react';
import { useEffect, useState } from 'react';
import { accountApi } from '../../api/account';
import type { AccountStatus } from '../../api/account';
import { ApiError } from '../../api/client';
import { useUI } from '../../stores/ui.store';
import { Field } from '../Field';
import { Button, Input, Tabs } from '../ui';

const errors: Record<string, string> = {
  INVALID_CREDENTIALS: '账号或密码不正确。', INVALID_INVITE: '邀请码无效、已过期或已用完。',
  USERNAME_UNAVAILABLE: '该账号名不可用。', RATE_LIMITED: '尝试次数过多，请稍后再试。',
  ACCOUNT_DISABLED: '该账号已停用。', VALIDATION_ERROR: '请检查账号、显示名称和密码格式。',
};
function AccountForm({ mode, success }: { mode: 'login' | 'register' | 'setup-admin'; success: (result: AccountStatus) => void }) {
  const [username, setUsername] = useState('');
  const [display, setDisplay] = useState('');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const signup = mode !== 'login';
  return <form className="stack" onSubmit={async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const account = await accountApi.enter(mode, { username, password, ...(signup && { display_name: display }),
        ...(mode === 'register' && invite.trim() && { invite_code: invite.trim() }) });
      useUI.getState().navigate('chats', '', true);
      success(account);
    } catch (error) {
      setError(error instanceof ApiError ? errors[error.code] ?? '暂时无法完成操作，请重试。' : '暂时无法连接酒馆服务。');
    } finally { setBusy(false); }
  }}>
    <Field label="账号">{(id) => <Input id={id} required minLength={3} maxLength={32} autoComplete="username"
      autoCapitalize="none" spellCheck={false} pattern="[a-zA-Z0-9_.\-]{3,32}" value={username} onChange={(e) => setUsername(e.target.value)} />}</Field>
    {signup && <Field label="显示名称">{(id) => <Input id={id} required maxLength={80} value={display} onChange={(e) => setDisplay(e.target.value)} />}</Field>}
    <Field label="密码">{(id) => <Input id={id} required type="password" minLength={8} maxLength={128}
      autoComplete={signup ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
    {mode === 'register' && <Field label="邀请码">{(id) => <Input id={id} maxLength={80} autoCapitalize="none"
      value={invite} onChange={(e) => setInvite(e.target.value)} />}</Field>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    <Button variant="primary" type="submit" loading={busy}><LockKeyhole />{mode === 'setup-admin' ? '创建管理员' : mode === 'register' ? '注册' : '登录'}</Button>
  </form>;
}
export default function AuthPage({ setup, success }: { setup: boolean; success: (account: AccountStatus) => void }) {
  useEffect(() => {
    if (setup && location.pathname !== '/setup-admin') history.replaceState(null, '', '/setup-admin');
  }, [setup]);
  return <main className="auth-screen cloud-auth-screen"><section className="auth-panel stack cloud-auth-panel">
    <span className="brand-mark"><Lamp size={22} aria-hidden="true" /></span>
    <div><h1>{setup ? '设置酒馆管理员' : 'AI 酒馆'}</h1>
      <p className="muted">{setup ? '创建第一个管理员账号以启用云端酒馆。' : '登录后继续你的故事。'}</p></div>
    {setup ? <AccountForm mode="setup-admin" success={success} /> : <Tabs label="账号操作" tabs={[
      { id: 'login', label: '登录', content: <AccountForm mode="login" success={success} /> },
      { id: 'register', label: '使用邀请码注册', content: <AccountForm mode="register" success={success} /> },
    ]} />}
  </section></main>;
}
