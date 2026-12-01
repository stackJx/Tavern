import { useRef, useState } from 'react';
import { toast } from 'sonner';

export function reportError(error: unknown) {
  toast.error(error instanceof Error ? error.message : '操作失败，请重试');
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
