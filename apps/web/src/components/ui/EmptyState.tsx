import type { ReactNode } from 'react';

export function EmptyState({ icon, title, description, action }: { icon: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return <div className="empty-state">
    <div className="empty-icon" aria-hidden="true">{icon}</div>
    <h2>{title}</h2>
    {description && <p>{description}</p>}
    {action && <div className="empty-action">{action}</div>}
  </div>;
}

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return <div className="ui-skeleton" role="status" aria-label="加载中">
    {Array.from({ length: lines }, (_, index) => <span key={index} />)}
  </div>;
}
