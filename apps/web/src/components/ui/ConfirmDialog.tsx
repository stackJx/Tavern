import type { ReactNode } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { useAction } from '../../lib/actions';

export type Confirm = { title: string; description: string; action: () => Promise<unknown>; label?: string };
export function ConfirmDialog({ confirm, onClose, children, disabled }: { confirm?: Confirm; onClose: () => void; children?: ReactNode; disabled?: boolean }) {
  const { busy, run } = useAction();
  return <Dialog open={Boolean(confirm)} onOpenChange={(open) => { if (!open && !busy) onClose(); }}
    title={confirm?.title ?? '确认操作'} description={confirm?.description} className="confirm-dialog"
    footer={<><Button onClick={onClose} disabled={busy} autoFocus>取消</Button><Button variant="danger" disabled={disabled} loading={busy} onClick={() => {
      if (confirm) void run(async () => { await confirm.action(); onClose(); });
    }}>{confirm?.label ?? '确认删除'}</Button></>}>
    {children}
  </Dialog>;
}
