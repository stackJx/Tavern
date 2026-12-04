import { useImperativeHandle, useLayoutEffect, useRef } from 'react';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

type Props = ComponentProps<'textarea'> & { autoResize?: boolean; maxRows?: number };
type Metrics = { line: number; frame: number };
export function Textarea({ className, autoResize, maxRows = 6, rows = 3, value, ref: outerRef, ...props }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const metrics = useRef<Metrics | null>(null);
  useImperativeHandle(outerRef, () => ref.current!, []);
  const resize = (node: HTMLTextAreaElement) => {
    const m = metrics.current;
    if (!m) return;
    node.style.height = 'auto';
    const limit = m.line * maxRows + m.frame;
    const full = node.scrollHeight + 2;
    node.style.height = Math.min(full, limit) + 'px';
    node.style.overflowY = full > limit ? 'auto' : 'hidden';
  };
  const measure = (node: HTMLTextAreaElement) => {
    const style = getComputedStyle(node);
    const line = Number.parseFloat(style.lineHeight) || 24;
    const frame = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth']
      .reduce((sum, key) => sum + (Number.parseFloat(style[key as keyof CSSStyleDeclaration] as string) || 0), 0);
    metrics.current = { line, frame };
  };
  useLayoutEffect(() => {
    const node = ref.current;
    if (!autoResize || !node) return;
    let width = 0;
    measure(node);
    resize(node);
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      measure(node);
      resize(node);
    });
    observer.observe(node);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoResize, maxRows]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!autoResize || !node) return;
    resize(node);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoResize, maxRows, value]);
  return <textarea {...props} ref={ref} rows={rows} value={value} data-autoresize={autoResize || undefined} className={cn('ui-input ui-textarea', className)} />;
}
