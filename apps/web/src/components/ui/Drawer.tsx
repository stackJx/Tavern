import { X } from 'lucide-react';
import { Dialog as Radix } from 'radix-ui';
import { cn } from '../../lib/cn';
import { Button } from './Button';
import { useOverlayFocus } from './Dialog';
import type { OverlayProps } from './Dialog';

export function Drawer({ open, onOpenChange, title, description, children, footer, className, side = 'right' }: OverlayProps & { side?: 'left' | 'right' | 'bottom' }) {
  const focus = useOverlayFocus();
  return <Radix.Root open={open} onOpenChange={onOpenChange}>
    <Radix.Portal>
      <Radix.Overlay className="ui-overlay" />
      <Radix.Content {...focus} className={cn('ui-drawer', 'drawer-' + side, className)} {...(!description ? { 'aria-describedby': undefined } : {})}>
        <div className="overlay-heading">
          <div><Radix.Title>{title}</Radix.Title>{description && <Radix.Description>{description}</Radix.Description>}</div>
          <Radix.Close asChild><Button size="icon" variant="ghost" aria-label="关闭抽屉"><X /></Button></Radix.Close>
        </div>
        <div className="overlay-body">{children}</div>
        {footer && <div className="overlay-footer">{footer}</div>}
      </Radix.Content>
    </Radix.Portal>
  </Radix.Root>;
}
