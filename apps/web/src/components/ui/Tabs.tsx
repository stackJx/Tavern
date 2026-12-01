import { Tabs as Radix } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

interface Tab { id: string; label: string; content: ReactNode; }
export function Tabs({ tabs, label, className, value, onChange }: {
  tabs: Tab[]; label: string; className?: string; value?: string; onChange?: (value: string) => void;
}) {
  return <Radix.Root className={cn('ui-tabs', className)} defaultValue={tabs[0]?.id} value={value} onValueChange={onChange}>
    <Radix.List aria-label={label} className="ui-tab-list">
      {tabs.map(({ id, label }) => <Radix.Trigger key={id} value={id} className="ui-tab">{label}</Radix.Trigger>)}
    </Radix.List>
    {tabs.map(({ id, content }) => <Radix.Content key={id} value={id} className="ui-tab-content">{content}</Radix.Content>)}
  </Radix.Root>;
}
