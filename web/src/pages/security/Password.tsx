import { type FormEvent, useState } from "react";
import { Section } from "../../components/PageHeader";
import { StatusText } from "../../components/StatusBadge";
import { authClient } from "../../lib/auth-client";

/** Change the password of the signed-in account. */
export function Password({ onOthersSignedOut }: { onOthersSignedOut: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [signOutOthers, setSignOutOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field: "current" | "repeat" } | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setDone(null);
    if (next !== repeat) {
      setError({ text: "The two new passwords do not match.", field: "repeat" });
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: signOutOthers,
      });
      if (res.error) throw new Error(res.error.message);
      setCurrent("");
      setNext("");
      setRepeat("");
      setDone(signOutOthers ? "Password changed. Every other device is signed out." : "Password changed.");
      if (signOutOthers) onOthersSignedOut();
    } catch (err) {
      setError({ text: (err instanceof Error && err.message) || "Could not change the password.", field: "current" });
    } finally {
      setBusy(false);
    }
  };

  const field = (id: "current" | "next" | "repeat", label: string, value: string, set: (v: string) => void) => {
    const bad = error?.field === id;
    return (
      <div>
        <label htmlFor={`pw-${id}`} className="pg-label">
          {label}
        </label>
        <input
          id={`pw-${id}`}
          type="password"
          required
          minLength={id === "current" ? undefined : 8}
          autoComplete={id === "current" ? "current-password" : "new-password"}
          value={value}
          onChange={(e) => set(e.target.value)}
          aria-invalid={bad || undefined}
          aria-describedby={bad ? "pw-error" : id === "next" ? "pw-next-hint" : undefined}
          className="pg-input"
        />
        {bad && (
          <p id="pw-error" role="alert" className="pg-field-error">
            {error.text}
          </p>
        )}
        {id === "next" && (
          <p id="pw-next-hint" className="pg-hint">
            At least 8 characters.
          </p>
        )}
      </div>
    );
  };

  return (
    <Section id="password-title" title="Password">
      <form onSubmit={save} className="pg-panel space-y-4 p-5">
        <div aria-live="polite" className="empty:hidden">
          {done && <StatusText state="up" label={done} className="!whitespace-normal" />}
        </div>
        {field("current", "Current password", current, setCurrent)}
        <div className="grid gap-4 sm:grid-cols-2">
          {field("next", "New password", next, setNext)}
          {field("repeat", "New password again", repeat, setRepeat)}
        </div>
        <label className="flex min-h-[40px] cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={signOutOthers}
            onChange={(e) => setSignOutOthers(e.target.checked)}
            className="pg-check"
          />
          Sign out every other device
        </label>
        <button type="submit" disabled={busy} className="pg-btn pg-btn--secondary">
          {busy ? "Saving" : "Change password"}
        </button>
      </form>
    </Section>
  );
}
