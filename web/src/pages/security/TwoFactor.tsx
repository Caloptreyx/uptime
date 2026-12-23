import QRCode from "qrcode";
import { type FormEvent, useState } from "react";
import { CopyButton } from "../../components/CopyButton";
import { CopyField } from "../../components/CopyField";
import { Dialog } from "../../components/Dialog";
import { Section } from "../../components/PageHeader";
import { StatusText } from "../../components/StatusBadge";
import { authClient } from "../../lib/auth-client";

/** Codes from an authenticator app at sign-in: set up, confirm, renew backup codes, turn off. */
export function TwoFactor({ enabled, onChanged }: { enabled: boolean; onChanged: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<{ secret: string | null; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Turning it off and renewing the backup codes ask for the password again. */
  const [confirming, setConfirming] = useState<"disable" | "regenerate" | null>(null);

  const attempt = async (e: FormEvent, fallback: string, request: () => Promise<void>) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await request();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  const start = (e: FormEvent) =>
    attempt(e, "Could not start the setup", async () => {
      const res = await authClient.twoFactor.enable({ password });
      if (res.error) throw new Error(res.error.message || "Could not start the setup");
      const totp = res.data && "totpURI" in res.data ? res.data : null;
      if (!totp?.totpURI) throw new Error("Could not start the setup");
      setBackupCodes(totp.backupCodes ?? []);
      setSetup({
        secret: totp.totpURI.match(/secret=([A-Z2-7]+)/i)?.[1] ?? null,
        // Dark modules on white scan reliably in every theme.
        qr: await QRCode.toDataURL(totp.totpURI, { width: 220, margin: 1, color: { dark: "#111213", light: "#ffffff" } }),
      });
      setPassword("");
    });

  const verify = (e: FormEvent) =>
    attempt(e, "Could not check the code", async () => {
      const res = await authClient.twoFactor.verifyTotp({ code: code.trim() });
      if (res.error) throw new Error(res.error.message || "That code is not right");
      setMessage("Two-factor sign-in is on. Keep the backup codes somewhere safe.");
      setSetup(null);
      setCode("");
      await onChanged();
    });

  const confirm = (e: FormEvent) =>
    attempt(e, "Request failed", async () => {
      if (confirming === "regenerate") {
        const res = await authClient.twoFactor.generateBackupCodes({ password });
        if (res.error) throw new Error(res.error.message || "Could not create backup codes");
        setBackupCodes(res.data?.backupCodes ?? []);
        setMessage("These are your new backup codes. The old ones no longer work.");
      } else {
        const res = await authClient.twoFactor.disable({ password });
        if (res.error) throw new Error(res.error.message || "Could not turn it off");
        setBackupCodes([]);
        setMessage("Two-factor sign-in is off.");
        await onChanged();
      }
      setPassword("");
      setConfirming(null);
    });

  const openConfirm = (action: "disable" | "regenerate") => {
    setError(null);
    setPassword("");
    setConfirming(action);
  };
  const closeConfirm = () => {
    setError(null);
    setPassword("");
    setConfirming(null);
  };

  return (
    <Section
      id="tfa-title"
      title="Two-factor sign-in"
      aside={<StatusText state={enabled ? "up" : "paused"} label={enabled ? "On" : "Off"} />}
    >
      <div className="pg-panel space-y-5 p-5">
        <div aria-live="polite" className="empty:hidden">
          {message && <StatusText state="up" label={message} className="!whitespace-normal" />}
        </div>
        {error && !confirming && (
          <p role="alert">
            <StatusText state="down" label={error} className="!whitespace-normal" />
          </p>
        )}

        {enabled ? (
          <>
            <p>Signing in asks for a code from your authenticator app.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => openConfirm("regenerate")} className="pg-btn pg-btn--secondary">
                New backup codes
              </button>
              <button type="button" onClick={() => openConfirm("disable")} className="pg-btn pg-btn--danger">
                Turn off
              </button>
            </div>
          </>
        ) : setup ? (
          <div className="grid gap-5 sm:grid-cols-[180px_minmax(0,1fr)]">
            <img
              src={setup.qr}
              alt="QR code for your authenticator app"
              className="h-[180px] w-[180px] rounded-[var(--r-md)] bg-white p-1.5"
            />
            <div className="min-w-0 space-y-4">
              <p>Scan the code with your authenticator app, then type the 6 digits it shows.</p>
              {setup.secret && <CopyField label="Or enter this key by hand" value={setup.secret} />}
              <form onSubmit={verify} className="space-y-4">
                <div>
                  <label htmlFor="totp-code" className="pg-label">
                    6-digit code
                  </label>
                  <input
                    id="totp-code"
                    type="text"
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="123456"
                    className="pg-input !w-40 font-mono"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={busy} className="pg-btn pg-btn--primary">
                    {busy ? "Checking" : "Turn on"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSetup(null);
                      setBackupCodes([]);
                      setCode("");
                      setError(null);
                    }}
                    className="pg-btn pg-btn--secondary"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          </div>
        ) : (
          <form onSubmit={start} className="space-y-4">
            <p>Ask for a code from an authenticator app at every sign-in, next to your password.</p>
            <div>
              <label htmlFor="totp-password" className="pg-label">
                Your password
              </label>
              <input
                id="totp-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="pg-input"
              />
            </div>
            <button type="submit" disabled={busy} className="pg-btn pg-btn--secondary">
              {busy ? "One moment" : "Set up two-factor"}
            </button>
          </form>
        )}

        {backupCodes.length > 0 && (
          <div className="pg-inset p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-[18px]">Backup codes</h3>
              <CopyButton value={backupCodes.join("\n")} label="Copy all backup codes" text="Copy all" />
            </div>
            <p className="mt-1">Each signs you in once if you lose your device. Uptime shows them only now.</p>
            <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 font-mono sm:grid-cols-3">
              {backupCodes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <Dialog
        open={confirming !== null}
        onClose={closeConfirm}
        title={confirming === "regenerate" ? "Create new backup codes?" : "Turn off two-factor?"}
        description={
          confirming === "regenerate"
            ? "The codes you have now stop working."
            : "Your password alone is then enough to sign in, and your backup codes stop working."
        }
      >
        <form onSubmit={confirm} className="space-y-4">
          <div>
            <label htmlFor="totp-confirm" className="pg-label">
              Your password
            </label>
            <input
              id="totp-confirm"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "totp-confirm-error" : undefined}
              className="pg-input"
            />
            {error && (
              <p id="totp-confirm-error" role="alert" className="pg-field-error">
                {error}
              </p>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={closeConfirm} className="pg-btn pg-btn--secondary">
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className={`pg-btn ${confirming === "regenerate" ? "pg-btn--primary" : "pg-btn--danger"}`}
            >
              {busy ? "One moment" : confirming === "regenerate" ? "Create new codes" : "Turn off two-factor"}
            </button>
          </div>
        </form>
      </Dialog>
    </Section>
  );
}
