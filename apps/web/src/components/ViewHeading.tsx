import type { ReactNode } from 'react';

export function ViewHeading({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <header className="view-heading">
    <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
    {actions && <div className="toolbar">{actions}</div>}
  </header>;
}
