import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

const badgeClass = cva('ui-badge', {
  variants: { variant: { default: '', accent: 'badge-accent', success: 'badge-success', warning: 'badge-warning', danger: 'badge-danger', info: 'badge-info' } },
  defaultVariants: { variant: 'default' },
});

export function Badge({ className, variant, ...props }: ComponentProps<'span'> & VariantProps<typeof badgeClass>) {
  return <span {...props} className={cn(badgeClass({ variant }), className)} />;
}
