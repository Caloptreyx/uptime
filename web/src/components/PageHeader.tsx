import type { ReactNode } from "react";

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Small line above the title: a back link, a status line or a breadcrumb. */
  eyebrow?: ReactNode;
  /** Buttons on the right edge; one primary at most. */
  actions?: ReactNode;
}

/** One header recipe for every dashboard view: h1, a short description, actions right. */
export function PageHeader({ title, description, eyebrow, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <div className="mb-2">{eyebrow}</div>}
        <h1 className="pg-page-title">{title}</h1>
        {description && <p className="pg-page-desc">{description}</p>}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      )}
    </header>
  );
}
