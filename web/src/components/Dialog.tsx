import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  /** Wider body for editors (default 540px). */
  width?: number;
  /** Shows something once, such as a token: only its own button closes it, not Escape or a stray click. */
  sticky?: boolean;
}

/**
 * Modal built on the native <dialog>: the browser traps focus, Escape closes it and focus returns
 * to the control that opened it. A click on the backdrop closes it too.
 */
export function Dialog({ open, onClose, title, description, children, width, sticky }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  // A next step in the same dialog removes the button that had the focus; keep the focus inside.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new title is a new step
  useEffect(() => {
    const d = ref.current;
    if (d?.open && !d.contains(document.activeElement)) d.focus();
  }, [title]);

  return (
    <dialog
      ref={ref}
      className="pg-dialog"
      style={width ? { width: `min(${width}px, calc(100vw - 32px))` } : undefined}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      tabIndex={-1}
      onCancel={(e) => {
        if (sticky) e.preventDefault();
      }}
      onClose={(e) => {
        // Browsers let a second Escape past a prevented cancel event: open it again.
        if (sticky && open) e.currentTarget.showModal();
        else onClose();
      }}
      onClick={(e) => {
        if (!sticky && e.target === e.currentTarget) onClose();
      }}
    >
      {open && (
        <div className="p-5 sm:p-7">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 id={titleId} className="text-[26px] leading-[1.08] tracking-[-0.018em] [overflow-wrap:anywhere]">
                {title}
              </h2>
              {description && (
                <p id={descId} className="pg-muted mt-2">
                  {description}
                </p>
              )}
            </div>
            {!sticky && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close dialog"
                className="pg-icon-btn -mr-2 -mt-1.5"
              >
                <X aria-hidden="true" />
              </button>
            )}
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
