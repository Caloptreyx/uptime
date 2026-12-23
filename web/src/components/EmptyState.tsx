import type { ReactNode } from "react";

interface EmptyStateProps {
  title: string;
  children?: ReactNode;
  /** One action that fills the empty space, e.g. a primary link. */
  action?: ReactNode;
}

/** "Nothing here yet": a planned line with no service on it, what belongs here, and how to add it. */
export function EmptyState({ title, children, action }: EmptyStateProps) {
  return (
    <div className="pg-empty">
      <svg width="148" height="20" viewBox="0 0 148 20" fill="none" aria-hidden="true">
        <path d="M18 10h112" stroke="var(--p-line-strong)" strokeWidth="6" strokeDasharray="10 7" />
        <circle cx="10" cy="10" r="7.5" fill="var(--p-surface)" stroke="var(--p-ink)" strokeWidth="4" />
        <circle cx="138" cy="10" r="7.5" fill="var(--p-surface)" stroke="var(--p-line-strong)" strokeWidth="4" />
      </svg>
      <div>
        <h3 className="pg-empty__title">{title}</h3>
        {children && <p className="pg-muted mt-2 max-w-[62ch]">{children}</p>}
      </div>
      {action}
    </div>
  );
}
