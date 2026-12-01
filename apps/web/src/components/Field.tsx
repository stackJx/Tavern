import { useId } from 'react';
import type { ReactNode } from 'react';

export function Field({ label, hint, children, className }: {
  label: string; hint?: string; children: (id: string) => ReactNode; className?: string;
}) {
  const id = useId();
  return <div className={'field ' + (className ?? '')}>
    <label htmlFor={id}>{label}</label>
    {children(id)}
    {hint && <small>{hint}</small>}
  </div>;
}
