import { Eye, EyeOff } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { BrandMark } from "../../components/BrandMark";
import { StatusText } from "../../components/StatusBadge";
import "../../styles/auth.css";

/**
 * Frame of sign in, sign up and password reset: a sign that names the step, the form beside it.
 * On phones the sign is the band above the form.
 */
export function AuthLayout({
  title,
  lede,
  children,
  footer,
}: {
  title: string;
  lede: string;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title}, Uptime`;
  }, [title]);

  return (
    <main className="au">
      <header className="au__sign">
        <p className="au__brand">
          <BrandMark size={34} />
          Uptime
        </p>
        <div>
          <h1 className="au__title">{title}</h1>
          <p className="au__lede">{lede}</p>
        </div>
        <ol className="au__line" aria-hidden="true">
          <li>Probe</li>
          <li>Check</li>
          <li>Alert</li>
          <li>Status page</li>
        </ol>
      </header>
      <div className="au__form">
        <div className="au__column">
          {children}
          {footer && <div className="au__footer">{footer}</div>}
        </div>
      </div>
    </main>
  );
}

/** The outcome of a step, above the button that repeats it. */
export function FormMessage({ id, failed, children }: { id?: string; failed?: boolean; children: string }) {
  return (
    <p id={id} role={failed ? "alert" : "status"}>
      <StatusText state={failed ? "down" : "up"} label={children} className="!whitespace-normal" />
    </p>
  );
}

/** Password field with a button that shows what was typed. */
export function PasswordInput({
  id,
  label,
  aside,
  hint,
  value,
  onChange,
  errorId,
  ...input
}: {
  id: string;
  label: string;
  /** Link on the label's line. */
  aside?: ReactNode;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  /** Id of the error that concerns this field. */
  errorId?: string;
  name: string;
  autoComplete: "new-password" | "current-password";
  autoFocus?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="pg-label">
          {label}
        </label>
        {aside}
      </div>
      <div className="relative">
        <input
          {...input}
          id={id}
          type={shown ? "text" : "password"}
          required
          minLength={8}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={errorId ? true : undefined}
          aria-describedby={[hint && `${id}-hint`, errorId].filter(Boolean).join(" ") || undefined}
          className="pg-input !pr-12"
        />
        <button
          type="button"
          onClick={() => setShown((v) => !v)}
          aria-pressed={shown}
          aria-label="Show password"
          className="pg-icon-btn absolute right-0.5 top-1/2 -translate-y-1/2"
        >
          {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </button>
      </div>
      {hint && (
        <p id={`${id}-hint`} className="pg-hint">
          {hint}
        </p>
      )}
    </div>
  );
}
