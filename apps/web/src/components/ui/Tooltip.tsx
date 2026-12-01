import { Tooltip as Radix } from 'radix-ui';
import type { ReactElement, ReactNode } from 'react';
import { useMedia } from '../../lib/use-media';

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <Radix.Provider delayDuration={300} skipDelayDuration={150}>{children}</Radix.Provider>;
}

export function Tooltip({ label, children }: { label: string; children: ReactElement }) {
  const mouse = useMedia('(hover: hover) and (pointer: fine)');
  if (!mouse) return children;
  return <Radix.Root>
    <Radix.Trigger asChild>{children}</Radix.Trigger>
    <Radix.Portal><Radix.Content className="ui-tooltip" sideOffset={8}>{label}</Radix.Content></Radix.Portal>
  </Radix.Root>;
}
