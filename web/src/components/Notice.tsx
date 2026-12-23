import { X } from "lucide-react";
import type { ReactNode } from "react";

/** The result of an action, or an error that concerns the whole view. */
export function Notice({
  tone,
  children,
  action,
  onDismiss,
}: {
  tone?: "down";
  children: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
}) {
  return (
    <div className="pg-notice" data-tone={tone} role={tone ? "alert" : "status"}>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</span>
      {action}
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label="Dismiss message" className="pg-icon-btn">
          <X aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
