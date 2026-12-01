import type { CloudSettings, PublicProvider } from '@tavern/shared';
import { Copy, Plus, RefreshCw, Shield, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { adminApi } from '../../api/account';
import type { Audit, Invite, UserWithUsage } from '../../api/account';
import { providersApi } from '../../api/providers';
import { copyText, useAction } from '../../lib/actions';
import { useCatalog } from '../../stores/catalog.store';
import { Field } from '../Field';
import { ModelPolicy } from '../providers/ModelPolicy';
import { ViewHeading } from '../ViewHeading';
import { Badge, Button, ConfirmDialog, Input, Skeleton, Switch, Tabs } from '../ui';
import type { Confirm } from '../ui';

const clock = (format: string) => new Date(format).toLocaleString();

function Invites() {
  const [items, setItems] = useState<Invite[]>();
  const [uses, setUses] = useState('1');
  const [expiry, setExpiry] = useState('');
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState<Confirm>();
  const { run, busy } = useAction();
  const reload = async () => setItems(await adminApi.invites());
  useEffect(() => { void run(reload); }, []);
  return <div className="stack">
    <form className="panel stack" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        await adminApi.createInvite({ max_uses: Number(uses), expires_at: expiry ? new Date(expiry).toISOString() : null, note });
        await reload();
      }, '邀请码已生成');
    }}>
      <div className="field-grid single-phone">
        <Field label="可使用次数">{(id) => <Input id={id} type="number" min={1} max={1000} required value={uses} onChange={(e) => setUses(e.target.value)} />}</Field>
        <Field label="到期时间（可选）">{(id) => <Input id={id} type="datetime-local" value={expiry} onChange={(e) => setExpiry(e.target.value)} />}</Field>
      </div>
      <Field label="备注（可选）">{(id) => <Input id={id} maxLength={250} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      <Button variant="primary" type="submit" loading={busy}><Plus />生成邀请码</Button>
    </form>
    {!items ? <Skeleton lines={3} /> : items.length ? items.map((item) => <article className="panel stack" key={item.code}>
      <div className="toolbar"><strong className="mono break-text">{item.code}</strong>
        <Badge>{item.expires_at && Date.parse(item.expires_at) <= Date.now() ? '已过期' : '剩余 ' + (item.max_uses - item.used_count) + ' 次'}</Badge></div>
      {item.note && <p className="break-text">{item.note}</p>}
      {item.expires_at && <p className="muted text-sm">到期于 {clock(item.expires_at)}</p>}
      <div className="toolbar"><Button onClick={() => void run(() => copyText(item.code), '已复制邀请码')}><Copy />复制</Button>
        <Button variant="ghost" onClick={() => setConfirm({ title: '撤销邀请码？', description: '撤销后此邀请码无法再用于注册。',
          label: '撤销邀请码', action: async () => { await adminApi.removeInvite(item.code); await reload(); } })}><Trash2 />撤销</Button></div>
    </article>) : <p className="muted">暂无邀请码。</p>}
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </div>;
}

function UserRow({ user, changed }: { user: UserWithUsage; changed: (value: UserWithUsage) => void }) {
  const [messages, setMessages] = useState(user.daily_message_limit?.toString() ?? '');
  const [tokens, setTokens] = useState(user.daily_token_limit?.toString() ?? '');
  const [confirm, setConfirm] = useState<Confirm>();
  const { run, busy } = useAction();
  const disabled = user.status === 'disabled';
  const save = async (fields: Parameters<typeof adminApi.changeUser>[1]) => changed(await adminApi.changeUser(user.id, fields));
  return <article className="panel stack">
    <div className="toolbar"><strong className="break-text">{user.display_name}</strong><span className="mono break-text muted">@{user.username}</span>
      <Badge>{user.role === 'admin' ? '管理员' : disabled ? '已停用' : '玩家'}</Badge></div>
    <p className="mono muted text-sm">今日 {user.quota.messages_used} / {user.quota.daily_message_limit} 条 · {user.quota.tokens_used.toLocaleString()} / {user.quota.daily_token_limit.toLocaleString()} tok</p>
    {user.role === 'player' && <form className="stack" onSubmit={(e) => {
      e.preventDefault(); void run(() => save({ daily_message_limit: messages === '' ? null : Number(messages),
        daily_token_limit: tokens === '' ? null : Number(tokens) }), '已保存额度');
    }}>
      <div className="field-grid single-phone">
        <Field label="每日消息额度">{(id) => <Input id={id} type="number" min={0} max={100000000} value={messages}
          placeholder="使用默认额度" onChange={(e) => setMessages(e.target.value)} />}</Field>
        <Field label="每日 Token 额度">{(id) => <Input id={id} type="number" min={0} max={100000000} value={tokens}
          placeholder="使用默认额度" onChange={(e) => setTokens(e.target.value)} />}</Field>
      </div>
      <div className="toolbar"><Button type="submit" loading={busy}>保存额度</Button>
        <Button variant="ghost" disabled={busy} onClick={() => {
          if (disabled) void run(() => save({ status: 'active' }), '玩家已启用');
          else setConfirm({ title: '停用玩家？', description: user.display_name, label: '停用玩家', action: () => save({ status: 'disabled' }) });
        }}>{disabled ? '启用玩家' : '停用玩家'}</Button></div>
    </form>}
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </article>;
}

function Users() {
  const [users, setUsers] = useState<UserWithUsage[]>();
  const { run, busy } = useAction();
  const reload = async () => setUsers(await adminApi.users());
  useEffect(() => { void run(reload); }, []);
  return <div className="stack">
    <Button onClick={() => void run(reload)} loading={busy}><RefreshCw />刷新用量</Button>
    {users?.map((user) => <UserRow key={user.id} user={user} changed={(updated) =>
      setUsers((current) => current?.map((record) => record.id === updated.id ? updated : record))} />) ?? <Skeleton lines={4} />}
  </div>;
}

const eventLabels: Record<string, string> = {
  login_failed: '登录失败', prompt_injection_blocked: '提示词索取拦截', prompt_leak_blocked: '流式指纹熔断',
  unauthorized_access: '越权访问', quota_exceeded: '超出额度',
};
function SecurityAudit() {
  const [items, setItems] = useState<Audit[]>();
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const { run, busy } = useAction();
  const reload = async (page: number) => {
    const result = await adminApi.audit(page);
    setItems(result.items);
    setPages(Math.max(1, Math.ceil(result.total / result.pageSize)));
    setPage(page);
  };
  useEffect(() => { void run(() => reload(1)); }, []);
  return <div className="stack">
    <div className="toolbar"><Button onClick={() => void run(() => reload(page))} loading={busy}><RefreshCw />刷新审计</Button></div>
    {!items ? <Skeleton lines={4} /> : !items.length ? <p className="muted">暂无安全事件。</p> : items.map((entry) => <article className="panel stack" key={entry.id}>
      <div className="toolbar"><Badge variant="warning">{eventLabels[entry.event_type] ?? entry.event_type}</Badge><time className="muted text-sm">{clock(entry.created_at)}</time></div>
      <p className="mono muted break-text">{entry.ip}{entry.user_id && ' · ' + entry.user_id}{entry.target_id && ' · ' + entry.target_id}</p>
    </article>)}
    <div className="toolbar"><Button disabled={busy || page <= 1} onClick={() => void run(() => reload(page - 1))}>上一页</Button>
      <span className="mono">{page} / {pages}</span><Button disabled={busy || page >= pages} onClick={() => void run(() => reload(page + 1))}>下一页</Button></div>
  </div>;
}

function PolicyProvider({ provider }: { provider: PublicProvider }) {
  const [exposed, setExposed] = useState(provider.exposed_to_players);
  const [allowed, setAllowed] = useState(provider.allowed_models);
  const { run, busy } = useAction();
  const refresh = useCatalog((state) => state.refresh);
  return <div className="panel stack">
    <strong className="break-text">{provider.name}</strong>
    <ModelPolicy exposed={exposed} allowed={allowed} models={[provider.default_model, ...provider.models_cache, ...provider.models_meta.map(({ id }) => id)]}
      change={(enabled, models) => { setExposed(enabled); setAllowed(models); }} />
    <Button loading={busy} onClick={() => void run(async () => {
      await providersApi.update(provider.id, { exposed_to_players: exposed, allowed_models: allowed });
      await refresh('providers');
    }, '已保存模型策略')}>保存模型策略</Button>
  </div>;
}

function Policies() {
  const [settings, setSettings] = useState<CloudSettings>();
  const providers = useCatalog((state) => state.providers);
  const { run, busy } = useAction();
  const change = (value: Partial<CloudSettings>) => setSettings((current) => current && { ...current, ...value });
  useEffect(() => { void run(async () => setSettings(await adminApi.settings())); }, []);
  return <div className="stack">
    {settings ? <form className="panel stack" onSubmit={(e) => {
      e.preventDefault(); void run(async () => setSettings(await adminApi.saveSettings(settings)), '系统策略已保存');
    }}>
      <Switch label="允许无邀请码注册" checked={settings.allow_open_registration} onChange={(allow_open_registration) => change({ allow_open_registration })} />
      <Switch label="默认隐藏玩家思考链" checked={settings.hide_reasoning_for_players} onChange={(hide_reasoning_for_players) => change({ hide_reasoning_for_players })} />
      <div className="field-grid single-phone">
        <Field label="默认每日消息数">{(id) => <Input id={id} type="number" min={0} max={100000000} required value={settings.default_daily_message_limit}
          onChange={(e) => change({ default_daily_message_limit: Number(e.target.value) })} />}</Field>
        <Field label="默认每日 Token 数">{(id) => <Input id={id} type="number" min={0} max={100000000} required value={settings.default_daily_token_limit}
          onChange={(e) => change({ default_daily_token_limit: Number(e.target.value) })} />}</Field>
      </div>
      <Button type="submit" variant="primary" loading={busy}>保存系统策略</Button>
    </form> : <Skeleton lines={3} />}
    <h2>模型开放策略</h2>
    {providers?.map((provider) => <PolicyProvider key={provider.id} provider={provider} />)}
  </div>;
}

export default function AdminConsole() {
  return <div className="view-scroll"><div className="view-container cloud-console">
    <ViewHeading title="运营管理" description="管理玩家、邀请码、每日额度与安全事件。" actions={<Shield size={26} className="accent" aria-hidden="true" />} />
    <Tabs label="运营管理工作区" tabs={[
      { id: 'invites', label: '邀请码', content: <Invites /> },
      { id: 'users', label: '用户与额度', content: <Users /> },
      { id: 'audit', label: '安全审计', content: <SecurityAudit /> },
      { id: 'policies', label: '系统策略', content: <Policies /> },
    ]} />
  </div></div>;
}
