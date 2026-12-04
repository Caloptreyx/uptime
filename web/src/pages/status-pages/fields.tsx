import { X } from "lucide-react";
import type { ReactNode } from "react";
import { CopyButton } from "../../components/CopyButton";

export interface ConfirmRequest {
  title: string;
  body: ReactNode;
  actionLabel: string;
  run: () => Promise<void>;
}

export function errText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/** The first sentence of a long text, for one-line cells; the full text goes in a title. */
export function firstSentence(text: string): string {
  const m = /^(.+?[.!?])(\s|$)/.exec(text.trim());
  return m ? m[1] : text.trim();
}

/** Escapes text for a double-quoted HTML attribute. */
export function htmlAttr(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** One settings group: title and help on the left, fields on the right (stacked on narrow screens). */
export function SettingsSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="sp-section">
      <div className="sp-section__intro">
        <h3>{title}</h3>
        {description && <p>{description}</p>}
      </div>
      <div className="sp-section__fields">{children}</div>
    </section>
  );
}

export function InlineError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-[13px]" style={{ color: "var(--st-down)" }}>
      {children}
    </p>
  );
}

/** A dismissible success line under the page header. */
export function Notice({ children, onDismiss }: { children: ReactNode; onDismiss: () => void }) {
  return (
    <p
      role="status"
      className="sp-callout flex items-center justify-between gap-3"
      style={{ borderLeftColor: "var(--st-up)" }}
    >
      <span>{children}</span>
      <button type="button" onClick={onDismiss} aria-label="Dismiss message" className="pg-icon-btn -my-1.5 -mr-1.5">
        <X className="h-4 w-4" />
      </button>
    </p>
  );
}

/** A read-only snippet (code or URL) with a copy button. */
export function SnippetField({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div id={id} className="pg-label">
        {label}
      </div>
      <div className="sp-snippet">
        <code aria-labelledby={id}>{value}</code>
        <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

export function CheckboxRow({
  checked,
  onChange,
  disabled,
  children,
  hint,
  tone,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
  /** Quiet line under the label. */
  hint?: ReactNode;
  tone?: string;
}) {
  return (
    <label
      className={`flex min-h-[32px] items-start gap-2.5 py-1 text-[13.5px] ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
      style={{ color: disabled ? "var(--p-muted)" : (tone ?? "var(--p-ink)") }}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="pg-check mt-[1px] shrink-0"
      />
      <span className="min-w-0">
        <span className="block leading-snug">{children}</span>
        {hint && (
          <span className="mt-0.5 block text-[12.5px] leading-snug" style={{ color: "var(--p-muted)" }}>
            {hint}
          </span>
        )}
      </span>
    </label>
  );
}
