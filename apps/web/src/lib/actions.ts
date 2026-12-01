import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { ApiError } from '../api/client';
import { useAccount } from '../stores/account.store';
import { formatLocalAiReport, isAbortError } from './diagnostics';

export function reportError(error: unknown) {
  const message = error instanceof Error ? error.message : '操作失败，请重试';
  const isPlayer = useAccount.getState().account?.user?.role === 'player';
  const shouldOfferCopy = !isPlayer
    && !isAbortError(error)
    && (!(error instanceof ApiError)
      || !error.status
      || error.status >= 500
      || (Boolean(error.requestId) && error.status !== 401));

  if (shouldOfferCopy) {
    toast.error(message, {
      action: {
        label: '复制诊断',
        onClick: () => {
          void copyText(formatLocalAiReport(error)).then(
            () => toast.success('已复制诊断信息'),
            () => toast.error('复制诊断信息失败'),
          );
        },
      },
    });
    return;
  }
  toast.error(message);
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  async function run<T>(work: () => Promise<T>, success?: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const result = await work();
      if (success) toast.success(success);
      return result;
    } catch (error) { reportError(error); }
    finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, run };
}

export async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; }
    catch { /* Use selection-based copy when clipboard permission is unavailable. */ }
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.style.cssText = 'position:fixed;opacity:0;inset:0;pointer-events:none';
  (document.activeElement?.closest('[role=dialog]') ?? document.body).appendChild(field);
  field.select();
  try {
    if (!document.execCommand('copy')) throw new Error('复制失败，可手动选择文本复制');
  } finally { field.remove(); }
}

export function downloadFile(url: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  document.body.append(link);
  link.click();
  link.remove();
}
