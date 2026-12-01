import { ChevronDown } from 'lucide-react';
import { Collapsible as Radix } from 'radix-ui';
import type { ReactNode } from 'react';

export function Collapsible({ label, children, icon, defaultOpen, open, onOpenChange, indicator, className = '' }: {
  label: string; children: ReactNode; icon?: ReactNode; defaultOpen?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; indicator?: ReactNode; className?: string;
}) {
  return <Radix.Root defaultOpen={defaultOpen} open={open} onOpenChange={onOpenChange} className={'ui-collapsible ' + className}>
    <Radix.Trigger className="collapse-trigger">{icon}<span>{label}</span>{indicator && <div className="collapse-indicator">{indicator}</div>}<ChevronDown size={16} className="collapse-chevron" /></Radix.Trigger>
    <Radix.Content className="collapse-content"><div>{children}</div></Radix.Content>
  </Radix.Root>;
}
