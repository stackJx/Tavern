import { DropdownMenu as Radix } from 'radix-ui';
import type { ReactElement, ReactNode } from 'react';

export function DropdownMenu({ trigger, items }: { trigger: ReactElement; items: { label: string; icon?: ReactNode; select: () => void; danger?: boolean; disabled?: boolean }[] }) {
  return <Radix.Root>
    <Radix.Trigger asChild>{trigger}</Radix.Trigger>
    <Radix.Portal>
      <Radix.Content className="ui-menu" sideOffset={6} align="end" collisionPadding={12}>
        {items.map(({ label, icon, select, danger, disabled }) => <Radix.Item disabled={disabled} key={label} onSelect={select} className={'ui-menu-item' + (danger ? ' danger-menu-item' : '')}>{icon}{label}</Radix.Item>)}
      </Radix.Content>
    </Radix.Portal>
  </Radix.Root>;
}
