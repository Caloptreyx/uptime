import type { ComponentType, ReactNode } from "react";

interface EmptyStateProps {
  icon?: ComponentType<{ className?: string }>;
  title: string;
  children?: ReactNode;
  /** One action that fills the empty space, e.g. a primary link. */
  action?: ReactNode;
}

/** A composed "nothing here yet" block that says how to populate the view. */
export function EmptyState({ icon: Icon, title, children, action }: EmptyStateProps) {
  return (
    <div className="pg-empty">
      {Icon && (
        <span className="pg-empty__icon" aria-hidden="true">
          <Icon className="h-5 w-5" />
        </span>
      )}
      <div>
        <h3 className="text-[16px] font-medium leading-snug">{title}</h3>
        {children && (
          <p
            className="mt-1 max-w-[60ch] text-[14px] leading-relaxed"
            style={{ color: "var(--p-muted)" }}
          >
            {children}
          </p>
        )}
      </div>
      {action}
    </div>
  );
}
