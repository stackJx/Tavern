import { useImperativeHandle, useLayoutEffect, useRef } from 'react';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

type Props = ComponentProps<'textarea'> & { autoResize?: boolean; maxRows?: number };
export function Textarea({ className, autoResize, maxRows = 6, rows = 3, value, ref: outerRef, ...props }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(outerRef, () => ref.current!, []);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!autoResize || !node) return;
    let width = 0;
    const resize = () => {
      const style = getComputedStyle(node);
      const line = Number.parseFloat(style.lineHeight) || 24;
      const frame = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth']
        .reduce((sum, key) => sum + (Number.parseFloat(style[key as keyof CSSStyleDeclaration] as string) || 0), 0);
      node.style.height = 'auto';
      const limit = line * maxRows + frame;
      node.style.height = Math.min(node.scrollHeight + 2, limit) + 'px';
      node.style.overflowY = node.scrollHeight + 2 > limit ? 'auto' : 'hidden';
    };
    resize();
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      resize();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [autoResize, maxRows, value]);
  return <textarea {...props} ref={ref} rows={rows} value={value} data-autoresize={autoResize || undefined} className={cn('ui-input ui-textarea', className)} />;
}
