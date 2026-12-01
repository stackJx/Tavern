import { X } from 'lucide-react';
import { Dialog as Radix } from 'radix-ui';
import { useRef } from 'react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Button } from './Button';

export interface OverlayProps {
  open: boolean; onOpenChange: (open: boolean) => void; title: string;
  description?: string; children: ReactNode; footer?: ReactNode; className?: string;
}

export function useOverlayFocus() {
  const origin = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus() {
      const current = document.activeElement;
      origin.current = current instanceof HTMLElement ? current : null;
    },
    onCloseAutoFocus(event: Event) {
      if (!origin.current || !origin.current.isConnected || origin.current.closest('[aria-hidden="true"]')) return;
      event.preventDefault();
      origin.current.focus({ preventScroll: true });
    },
  };
}

export function Dialog({ open, onOpenChange, title, description, children, footer, className }: OverlayProps) {
  const focus = useOverlayFocus();
  return <Radix.Root open={open} onOpenChange={onOpenChange}>
    <Radix.Portal>
      <Radix.Overlay className="ui-overlay" />
      <Radix.Content {...focus} className={cn('ui-dialog', className)} {...(!description ? { 'aria-describedby': undefined } : {})}>
        <div className="overlay-heading">
          <div><Radix.Title>{title}</Radix.Title>{description && <Radix.Description>{description}</Radix.Description>}</div>
          <Radix.Close asChild><Button variant="ghost" size="icon" aria-label="关闭弹窗"><X /></Button></Radix.Close>
        </div>
        <div className="overlay-body">{children}</div>
        {footer && <div className="overlay-footer">{footer}</div>}
      </Radix.Content>
    </Radix.Portal>
  </Radix.Root>;
}
