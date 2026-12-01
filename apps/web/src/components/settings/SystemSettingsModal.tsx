import { Download, LockKeyhole, LogOut, Upload } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import type { AuthStatus } from '@tavern/shared';
import { announceAuth, systemApi } from '../../api/system';
import { downloadFile, reportError, useAction } from '../../lib/actions';
import { useAccount } from '../../stores/account.store';
import { useUI } from '../../stores/ui.store';
import { Field } from '../Field';
import { FileButton } from '../FileButton';
import { Badge, Button, ConfirmDialog, Dialog, Input, Skeleton, buttonClass } from '../ui';
import type { Confirm } from '../ui';

const MediaSettings = lazy(() => import('../illustrations/MediaSettings'));

export default function SystemSettingsModal({ onMediaClose }: { onMediaClose?: () => void } = {}) {
  const cloud = useAccount((state) => state.account?.mode === 'cloud');
  const { systemSettings, setSystemSettings } = useUI();
  const [status, setStatus] = useState<AuthStatus>();
  const [first, setFirst] = useState('');
  const [current, setCurrent] = useState('');
  const [confirm, setConfirm] = useState<Confirm>();
  const action = useAction();

  useEffect(() => {
    if (!systemSettings || cloud || onMediaClose) return;
    const controller = new AbortController();
    void systemApi.status(controller.signal).then((next) => { if (!controller.signal.aborted) setStatus(next); })
      .catch((error) => { if (!controller.signal.aborted) reportError(error); });
    return () => controller.abort();
  }, [systemSettings, cloud, onMediaClose]);

  if (onMediaClose) return <Dialog open title="媒体与生图" description="系统设置"
    onOpenChange={(open) => { if (!open) onMediaClose(); }} className="system-dialog">
    <Suspense fallback={<Skeleton lines={3} />}><MediaSettings embedded /></Suspense>
  </Dialog>;

  const close = () => { setFirst(''); setCurrent(''); setSystemSettings(false); };
  return <>
    <Dialog open={systemSettings} onOpenChange={(open) => { if (!open) close(); }} title="安全与备份" className="system-dialog">
      <div className="stack">
        {!cloud && <section className="panel stack">
          <div className="toolbar"><LockKeyhole size={17} className="accent" /><h2>访问口令</h2>
            {status && <Badge variant={status.enabled ? 'success' : 'default'}>{status.enabled ? '已启用' : '未开启'}</Badge>}
          </div>
          {!status ? <Skeleton lines={2} /> : <form className="stack" onSubmit={(event) => {
            event.preventDefault();
            void action.run(async () => {
              const next = await systemApi.setup(first, status.enabled ? current : undefined);
              setStatus(next);
              announceAuth(next);
              setFirst(''); setCurrent('');
            }, status.enabled ? '访问口令已更新' : '访问口令已开启');
          }}>
            {status.enabled && <Field label="当前口令">{(id) => <Input id={id} type="password" autoComplete="current-password" maxLength={128}
              value={current} onChange={(event) => setCurrent(event.target.value)} />}</Field>}
            <Field label={status.enabled ? '新口令' : '设置口令'} hint="支持 4 至 128 个字符。">{(id) => <Input id={id} type="password" autoComplete="new-password"
              value={first} minLength={4} maxLength={128} onChange={(event) => setFirst(event.target.value)} />}</Field>
            <div className="toolbar">
              <Button type="submit" variant="primary" loading={action.busy} disabled={first.length < 4 || (status.enabled && !current)}>
                {status.enabled ? '更换口令' : '开启口令锁'}</Button>
              {status.enabled && <>
                <Button disabled={!current || action.busy} variant="ghost" onClick={() => setConfirm({
                  title: '关闭口令锁？', description: '能够连接服务的设备将可以直接访问酒馆。', label: '关闭口令锁',
                  action: async () => {
                    const next = await systemApi.disable(current);
                    setStatus(next); announceAuth(next); setCurrent(''); setFirst('');
                  },
                })}>关闭口令锁</Button>
                <Button variant="ghost" disabled={action.busy} onClick={() => void action.run(async () => {
                  const next = await systemApi.logout();
                  close();
                  announceAuth(next);
                })}><LogOut />登出</Button>
              </>}
            </div>
          </form>}
        </section>}
        <section className="panel stack">
          <div className="toolbar"><Download size={17} className="accent" /><h2>整库备份</h2></div>
          <p className="muted text-sm">脱敏备份包含数据库和素材，省略模型密钥、额外请求头与访问口令配置。</p>
          <div className="toolbar">
            <a className={buttonClass({ variant: 'secondary' })} href={systemApi.backup()} download><Download size={16} />下载脱敏备份</a>
            <Button variant="ghost" onClick={() => setConfirm({
              title: '下载包含密钥的备份？', description: '文件会包含明文模型密钥及访问口令配置，请保存在可信位置。', label: '下载完整备份',
              action: async () => { downloadFile(systemApi.backup(true)); },
            })}>下载完整备份</Button>
          </div>
        </section>
        <section className="panel stack">
          <div className="toolbar"><Upload size={17} className="accent" /><h2>恢复备份</h2></div>
          <p className="muted text-sm">选择 .zip 整库备份。恢复成功后页面会重新加载。</p>
          <div className="toolbar">
            <FileButton accept=".zip,application/zip" onFile={(file) => setConfirm({
              title: '恢复整库备份？', description: `「${file.name}」将替换当前数据库及素材。建议先下载当前备份。`, label: '恢复备份',
              action: async () => { await systemApi.restore(file); window.location.replace('/'); },
            })}>选择备份 ZIP</FileButton>
          </div>
        </section>
      </div>
    </Dialog>
    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(undefined)} />
  </>;
}
