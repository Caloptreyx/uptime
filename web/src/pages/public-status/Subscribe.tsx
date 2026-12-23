import { CircleCheck } from "lucide-react";
import { useState } from "react";
import { type PublicStatusPayload, api } from "../../lib/api";
import { capitalize } from "../../lib/format";

type Mode = "email" | "webhook";

/** Subscribe by email (confirmed by a link when the server sends mail) or by signed webhook. */
export function Subscribe({ data, headingId }: { data: PublicStatusPayload; headingId: string }) {
  const [mode, setMode] = useState<Mode>("email");
  const [target, setTarget] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ target: string; confirm: boolean } | null>(null);

  const choose = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    setTarget("");
    setDone(null);
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = target.trim();
    if (mode === "email" && !/^\S+@\S+\.\S+$/.test(value)) {
      setError("Enter an email address like name@company.com.");
      return;
    }
    if (mode === "webhook" && !/^https?:\/\/\S+$/i.test(value)) {
      setError("Enter a full URL that starts with https://");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await api<{ subscribed?: boolean; verification_required?: boolean }>(
        `/api/v1/public/status/${data.slug}/subscribe`,
        {
          method: "POST",
          body: JSON.stringify(
            mode === "webhook"
              ? { subscriber_type: "webhook", webhook_url: value, webhook_secret: secret.trim() || undefined }
              : { subscriber_type: "email", email: value },
          ),
        },
      );
      if (!res?.subscribed) {
        setError("The server did not confirm the subscription. Try again.");
        return;
      }
      setDone({ target: value, confirm: res.verification_required === true });
      setTarget("");
      setSecret("");
    } catch (err) {
      setError(err instanceof Error ? `${capitalize(err.message.replace(/\.$/, ""))}.` : "Could not subscribe. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 id={headingId} tabIndex={-1} className="pg-section-title outline-none">
          Get updates
        </h2>
        <p className="pg-muted mt-1">A message when an incident opens, changes or is resolved.</p>
      </div>
      <div className="pg-segmented" role="group" aria-label="How to get updates">
        <button type="button" className="pg-segmented__item" aria-pressed={mode === "email"} onClick={() => choose("email")}>
          Email
        </button>
        <button
          type="button"
          className="pg-segmented__item"
          aria-pressed={mode === "webhook"}
          onClick={() => choose("webhook")}
        >
          Webhook
        </button>
      </div>
      {done ? (
        <div role="status">
          <p className="flex items-start gap-2.5 [overflow-wrap:anywhere]">
            <CircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-[var(--st-up)]" aria-hidden="true" />
            <span>
              {done.confirm
                ? `Check your inbox. We sent a link to ${done.target}, and updates start once you open it.`
                : `Subscribed. Updates go to ${done.target}.`}
            </span>
          </p>
          <button type="button" className="pg-link mt-3" onClick={() => setDone(null)}>
            Add another {mode === "webhook" ? "webhook" : "address"}
          </button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-3">
          <div>
            <label htmlFor="sub-target" className="pg-label">
              {mode === "email" ? "Email address" : "Webhook URL"}
            </label>
            <input
              key={mode}
              id="sub-target"
              type={mode === "email" ? "email" : "url"}
              autoComplete={mode === "email" ? "email" : "off"}
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                setError(null);
              }}
              placeholder={mode === "email" ? "name@company.com" : "https://ops.example.com/uptime-events"}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "sub-error" : undefined}
              className="pg-input"
            />
            {error && (
              <p id="sub-error" role="alert" className="pg-field-error">
                {error}
              </p>
            )}
          </div>
          {mode === "webhook" && (
            <div>
              <label htmlFor="sub-secret" className="pg-label">
                Signing secret (optional)
              </label>
              <input
                id="sub-secret"
                type="text"
                autoComplete="off"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                aria-describedby="sub-secret-hint"
                className="pg-input font-mono"
              />
              <p id="sub-secret-hint" className="pg-hint">
                Each request is signed with it in the X-Uptime-Signature header (HMAC).
              </p>
            </div>
          )}
          <button type="submit" disabled={busy} className="pg-btn pg-btn--primary">
            {busy ? "Subscribing" : mode === "email" ? "Subscribe by email" : "Add webhook"}
          </button>
        </form>
      )}
    </div>
  );
}
