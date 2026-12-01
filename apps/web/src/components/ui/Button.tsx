import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { LoaderCircle } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export const buttonClass = cva('ui-button', {
  variants: {
    variant: { primary: 'button-primary', secondary: 'button-secondary', ghost: 'button-ghost', danger: 'button-danger' },
    size: { sm: 'button-sm', md: 'button-md', icon: 'button-icon' },
  },
  defaultVariants: { variant: 'secondary', size: 'md' },
});

type Props = ComponentProps<'button'> & VariantProps<typeof buttonClass> & { loading?: boolean };
export function Button({ className, variant, size, loading, disabled, children, type = 'button', ...props }: Props) {
  return <button {...props} type={type} className={cn(buttonClass({ variant, size }), className)} disabled={disabled || loading} aria-busy={loading || undefined}>
    {loading && <LoaderCircle className="animate-spin" aria-hidden="true" />}{children}
  </button>;
}
