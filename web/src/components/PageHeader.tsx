import type { ReactNode } from "react";

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Buttons on the right edge; one primary at most. */
  actions?: ReactNode;
}

/** One header recipe for every dashboard view: h1, a short description, actions right. */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between md:gap-8">
      <div className="min-w-0">
        <h1 className="pg-page-title">{title}</h1>
        {description && <p className="pg-page-desc">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** A titled part of a page, hung from a heavy rule. */
export function Section({
  id,
  title,
  aside,
  children,
  className = "",
}: {
  /** Id of the heading; also names the section. */
  id: string;
  title: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-labelledby={id} className={`pg-section min-w-0 ${className}`}>
      <div className="pg-section__head">
        <h2 id={id} className="pg-section-title">
          {title}
        </h2>
        {aside && <div className="pg-section__aside">{aside}</div>}
      </div>
      {children}
    </section>
  );
}
