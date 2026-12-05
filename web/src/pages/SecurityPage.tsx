import { KeyRound, LogOut, Monitor, Trash2 } from "lucide-react";
import QRCode from "qrcode";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import { CopyButton } from "../components/CopyButton";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { StatusGlyph } from "../components/StatusBadge";
import {
  type ApiTokenItem,
  type AuthMeResponse,
  type AuthProvidersResponse,
  type CreateApiTokenResponse,
  api,
} from "../lib/api";
import { authClient } from "../lib/auth-client";
import { formatDateTime } from "../lib/format";
import { relativeTime } from "../lib/time";
import "../styles/settings.css";

/** One settings row: title and help on the left, the controls on the right on wide screens. */
function SettingsRow({
  id,
  title,
  badge,
  help,
  children,
}: {
  id: string;
  title: string;
  badge?: ReactNode;
  help: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="pg-set">
      <div className="pg-set__aside">
        <h2 id={id} className="pg-set__title">
          {title}
          {badge}
        </h2>
        <p className="pg-set__help">{help}</p>
      </div>
      <div className="pg-set__body">{children}</div>
    </section>
  );
}

function SecretRow({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div>
      <div id={id} className="pg-label">
        {label}
      </div>
      <div className="pg-secret">
        <code aria-labelledby={id}>{value}</code>
        <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

function Notice({ tone, children }: { tone: "up" | "down"; children: ReactNode }) {
  return (
    <div role={tone === "down" ? "alert" : "status"} className="pg-notice" data-tone={tone}>
      <StatusGlyph state={tone} size={9} />
      <span>{children}</span>
    </div>
  );
}

function CodeBlock({ label, value, copyLabel }: { label: string; value: string; copyLabel: string }) {
  return (
    <div className="pg-panel overflow-hidden">
      <div className="pg-panel__head">
        <span className="pg-chip">{label}</span>
        <CopyButton value={value} label={copyLabel} text="Copy" />
      </div>
      <pre className="pg-code" style={{ border: 0, borderRadius: 0 }}>
        {value}
      </pre>
    </div>
  );
}

interface SessionRow {
  id: string;
  token: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  expiresAt: Date | string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** "Firefox on macOS" from a user agent string; the raw string goes in a tooltip. */
function deviceName(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\/|Chromium\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : null;
  const os = /iPhone|iPad/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X|Macintosh/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? ua.split(/[\s/]/)[0] ?? "Unknown device";
}

const isoOf = (d: Date | string) => new Date(d).toISOString();

export function SecurityPage({
  me,
  onRefreshMe,
}: {
  me: AuthMeResponse;
  onRefreshMe: () => Promise<void>;
}) {
  // TOTP 2FA state
  const [totpPassword, setTotpPassword] = useState("");
  const [totpUri, setTotpUri] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [verifyCode, setVerifyCode] = useState("");
  // Password-confirmed 2FA actions: turning it off or issuing a fresh set of backup codes.
  const [passwordAction, setPasswordAction] = useState<"disable" | "regenerate" | null>(null);
  const [confirmPassword, setConfirmPassword] = useState("");
  const [totpBusy, setTotpBusy] = useState(false);
  const [totpMsg, setTotpMsg] = useState<string | null>(null);
  const [totpErr, setTotpErr] = useState<string | null>(null);
  const [passwordErr, setPasswordErr] = useState<string | null>(null);

  // API tokens state
  const [tokens, setTokens] = useState<ApiTokenItem[] | null>(null);
  const [tokensErr, setTokensErr] = useState<string | null>(null);
  const [tokenDialog, setTokenDialog] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [tokenRole, setTokenRole] = useState("admin");
  const [expiresDays, setExpiresDays] = useState("90");
  const [creatingToken, setCreatingToken] = useState(false);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [revealToken, setRevealToken] = useState<string | null>(null);
  const [tokenErr, setTokenErr] = useState<string | null>(null);
  const [toRevoke, setToRevoke] = useState<ApiTokenItem | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeErr, setRevokeErr] = useState<string | null>(null);

  const isOrgAdmin =
    me.is_server_admin ||
    me.active_organization_role === "owner" ||
    me.active_organization_role === "admin";

  const loadTokens = () => {
    if (!isOrgAdmin) return;
    api<ApiTokenItem[]>("/api/v1/tokens")
      .then((rows) => {
        setTokens(rows);
        setTokensErr(null);
      })
      .catch((err) => {
        setTokens((prev) => prev ?? []);
        setTokensErr(err instanceof Error ? err.message : "Could not load tokens");
      });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload when the workspace changes
  useEffect(loadTokens, [isOrgAdmin, me.active_organization_id]);


  // Password change
  const [passwordLogin, setPasswordLogin] = useState(true);
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [repeatPw, setRepeatPw] = useState("");
  const [signOutOthers, setSignOutOthers] = useState(true);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [pwMismatch, setPwMismatch] = useState(false);
  const [pwDone, setPwDone] = useState<string | null>(null);

  // Signed-in devices
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [sessionsErr, setSessionsErr] = useState<string | null>(null);
  const [sessionBusy, setSessionBusy] = useState<string | null>(null);

  useEffect(() => {
    api<AuthProvidersResponse>("/api/auth/providers")
      .then((res) => setPasswordLogin(res.passwordEnabled !== false))
      .catch(() => {});
  }, []);

  const loadSessions = () => {
    Promise.all([authClient.listSessions(), authClient.getSession()])
      .then(([list, current]) => {
        if (list.error) {
          setSessions((prev) => prev ?? []);
          setSessionsErr(list.error.message || "Could not load signed-in devices");
          return;
        }
        setSessionsErr(null);
        setCurrentSessionId(current.data?.session.id ?? null);
        const rows = (list.data ?? []) as unknown as SessionRow[];
        setSessions(
          [...rows].sort(
            (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
          ),
        );
      })
      .catch((err) => {
        setSessions((prev) => prev ?? []);
        setSessionsErr(err instanceof Error ? err.message : "Could not load signed-in devices");
      });
  };

  useEffect(loadSessions, []);

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwErr(null);
    setPwDone(null);
    if (newPw !== repeatPw) {
      setPwMismatch(true);
      return;
    }
    setPwMismatch(false);
    setPwBusy(true);
    try {
      const res = await authClient.changePassword({
        currentPassword: currentPw,
        newPassword: newPw,
        revokeOtherSessions: signOutOthers,
      });
      if (res.error) {
        setPwErr(res.error.message || "The password could not be changed.");
        return;
      }
      setCurrentPw("");
      setNewPw("");
      setRepeatPw("");
      setPwDone(
        signOutOthers
          ? "Password changed. Every other device was signed out."
          : "Password changed.",
      );
      if (signOutOthers) loadSessions();
    } catch (err) {
      setPwErr(err instanceof Error ? err.message : "The password could not be changed.");
    } finally {
      setPwBusy(false);
    }
  };

  const revokeSession = async (row: SessionRow | "others") => {
    setSessionsErr(null);
    setSessionBusy(row === "others" ? "others" : row.id);
    try {
      const res =
        row === "others"
          ? await authClient.revokeOtherSessions()
          : await authClient.revokeSession({ token: row.token });
      if (res.error) {
        setSessionsErr(res.error.message || "Could not sign out that device");
        return;
      }
      loadSessions();
    } catch (err) {
      setSessionsErr(err instanceof Error ? err.message : "Could not sign out that device");
    } finally {
      setSessionBusy(null);
    }
  };

  const handleStartEnable2FA = async (e: FormEvent) => {
    e.preventDefault();
    setTotpErr(null);
    setTotpMsg(null);
    setTotpBusy(true);
    try {
      const res = await authClient.twoFactor.enable({
        password: totpPassword,
      });
      if (res.error) {
        setTotpErr(res.error.message || "Could not start two-factor setup");
        return;
      }
      const totpData = res.data && "totpURI" in res.data ? res.data : null;
      const uri = totpData?.totpURI ?? null;
      setTotpUri(uri);
      setBackupCodes(totpData?.backupCodes ?? []);
      if (uri) {
        // QR needs fixed dark-on-white modules to scan reliably in every theme.
        const dataUrl = await QRCode.toDataURL(uri, {
          width: 220,
          margin: 1,
          color: { dark: "#0f1f10", light: "#ffffff" },
        });
        setQrDataUrl(dataUrl);
      }
      setTotpPassword("");
    } catch (err) {
      setTotpErr(err instanceof Error ? err.message : "Failed to enable 2FA");
    } finally {
      setTotpBusy(false);
    }
  };

  const handleVerifyEnable2FA = async (e: FormEvent) => {
    e.preventDefault();
    setTotpErr(null);
    setTotpBusy(true);
    try {
      const res = await authClient.twoFactor.verifyTotp({
        code: verifyCode.trim(),
      });
      if (res.error) {
        setTotpErr(res.error.message || "Invalid 6-digit code");
        return;
      }
      setTotpMsg("Two-factor authentication is on. Keep your backup codes somewhere safe.");
      setTotpUri(null);
      setQrDataUrl(null);
      setVerifyCode("");
      await onRefreshMe();
    } catch (err) {
      setTotpErr(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setTotpBusy(false);
    }
  };

  const handlePasswordAction = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordErr(null);
    setTotpMsg(null);
    setTotpBusy(true);
    try {
      if (passwordAction === "regenerate") {
        const res = await authClient.twoFactor.generateBackupCodes({
          password: confirmPassword,
        });
        if (res.error) {
          setPasswordErr(res.error.message || "Could not generate backup codes");
          return;
        }
        setBackupCodes(res.data?.backupCodes ?? []);
        setTotpMsg("New backup codes are ready. Your previous codes no longer work.");
      } else {
        const res = await authClient.twoFactor.disable({
          password: confirmPassword,
        });
        if (res.error) {
          setPasswordErr(res.error.message || "Could not disable 2FA");
          return;
        }
        setBackupCodes([]);
        setTotpMsg("Two-factor authentication is off.");
        await onRefreshMe();
      }
      setConfirmPassword("");
      setPasswordAction(null);
    } catch (err) {
      setPasswordErr(err instanceof Error ? err.message : "Request failed");
    } finally {
      setTotpBusy(false);
    }
  };

  const openPasswordAction = (action: "disable" | "regenerate") => {
    setPasswordErr(null);
    setConfirmPassword("");
    setPasswordAction(action);
  };

  const handleCreateToken = async (e: FormEvent) => {
    e.preventDefault();
    setTokenErr(null);
    setCreatingToken(true);
    try {
      const res = await api<CreateApiTokenResponse>("/api/v1/tokens", {
        method: "POST",
        body: JSON.stringify({
          name: tokenName.trim(),
          role: tokenRole,
          expires_in_days: expiresDays ? Number(expiresDays) : null,
        }),
      });
      setCreatedToken(res.raw_token);
      setRevealToken(res.raw_token);
      setTokenName("");
      loadTokens();
    } catch (err) {
      setTokenErr(err instanceof Error ? err.message : "Failed to create API token");
    } finally {
      setCreatingToken(false);
    }
  };

  const handleRevokeToken = async () => {
    if (!toRevoke) return;
    setRevoking(true);
    setRevokeErr(null);
    try {
      await api(`/api/v1/tokens/${toRevoke.id}`, { method: "DELETE" });
      setToRevoke(null);
      loadTokens();
    } catch (err) {
      setRevokeErr(err instanceof Error ? err.message : "Could not revoke the token");
    } finally {
      setRevoking(false);
    }
  };

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://uptime.example.com";

  const cliSnippet = `export UPTIME_URL="${origin}"
export UPTIME_TOKEN="${createdToken ?? "pgk_your_api_token"}"
uptime export --out uptime.json
uptime diff --file uptime.json
uptime apply --file uptime.json`;

  const promSnippet = `scrape_configs:
  - job_name: uptime
    metrics_path: /metrics
    # authorization:
    #   credentials: "<METRICS_TOKEN>"
    static_configs:
      - targets: ["${origin.replace(/^https?:\/\//, "")}"]`;

  const secretMatch = totpUri?.match(/secret=([A-Z2-7]+)/i)?.[1] ?? null;
  const enabled = !!me.user.twoFactorEnabled;



  const openCreateToken = () => {
    setTokenErr(null);
    setRevealToken(null);
    setTokenDialog(true);
  };

  return (
    <div className="pg-enter pg-settings">
      <PageHeader
        title="Security and API"
        description="Protect your account with two-factor authentication, issue API tokens for CLI and CI sync, and point Prometheus at Uptime."
      />

      <div className="mt-6">
        {/* Two-factor authentication */}
        <SettingsRow
          id="tfa-title"
          title="Two-factor authentication"
          badge={
            <span className="pg-badge" data-state={enabled ? "up" : "degraded"}>
              <StatusGlyph state={enabled ? "up" : "degraded"} size={9} />
              {enabled ? "On" : "Off"}
            </span>
          }
          help="Time-based codes from 1Password, Bitwarden, Authy, Google Authenticator or any TOTP app."
        >
          <div className="pg-panel">
            <div className="pg-panel__body space-y-4">
              {totpMsg && <Notice tone="up">{totpMsg}</Notice>}
              {totpErr && <Notice tone="down">{totpErr}</Notice>}

              {!enabled && !totpUri && (
                <form onSubmit={handleStartEnable2FA} className="flex flex-col gap-3 sm:flex-row sm:items-end">
                  <div className="w-full sm:max-w-sm">
                    <label htmlFor="totp-enable-pw" className="pg-label">
                      Confirm your password
                    </label>
                    <input
                      id="totp-enable-pw"
                      type="password"
                      required
                      autoComplete="current-password"
                      value={totpPassword}
                      onChange={(e) => setTotpPassword(e.target.value)}
                      className="pg-input"
                    />
                  </div>
                  <button type="submit" disabled={totpBusy} className="pg-btn pg-btn--primary">
                    <span>{totpBusy ? "Generating..." : "Set up two-factor"}</span>
                    {!totpBusy && <ArrowGlyph />}
                  </button>
                </form>
              )}

              {totpUri && (
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-[200px_minmax(0,1fr)]">
                  <div className="flex justify-center sm:block">
                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt="QR code for your authenticator app"
                        className="h-[200px] w-[200px] rounded-[4px] bg-white p-2"
                      />
                    ) : (
                      <div className="pg-skeleton h-[200px] w-[200px]" />
                    )}
                  </div>

                  <div className="min-w-0 space-y-4">
                    <ol className="space-y-2 text-[13.5px]">
                      <li className="flex gap-2.5">
                        <span className="pg-welcome__step" aria-hidden="true">1</span>
                        <span>Scan the QR code with your authenticator app, or enter the key below.</span>
                      </li>
                      <li className="flex gap-2.5">
                        <span className="pg-welcome__step" aria-hidden="true">2</span>
                        <span>Type the 6-digit code it shows to turn two-factor on.</span>
                      </li>
                    </ol>

                    {secretMatch && <SecretRow id="totp-secret" label="Setup key" value={secretMatch} />}

                    <form onSubmit={handleVerifyEnable2FA} className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
                      <div className="w-full sm:max-w-[180px]">
                        <label htmlFor="totp-verify-code" className="pg-label">
                          6-digit code
                        </label>
                        <input
                          id="totp-verify-code"
                          type="text"
                          required
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          value={verifyCode}
                          onChange={(e) => setVerifyCode(e.target.value)}
                          placeholder="123456"
                          className="pg-input font-mono tracking-[0.14em]"
                        />
                      </div>
                      <button type="submit" disabled={totpBusy} className="pg-btn pg-btn--primary">
                        <span>{totpBusy ? "Verifying..." : "Verify and turn on"}</span>
                        {!totpBusy && <ArrowGlyph />}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTotpUri(null);
                          setQrDataUrl(null);
                          setBackupCodes([]);
                          setVerifyCode("");
                          setTotpErr(null);
                        }}
                        className="pg-btn pg-btn--secondary"
                      >
                        Cancel
                      </button>
                    </form>
                  </div>
                </div>
              )}

              {backupCodes.length > 0 && (
                <div className="pg-notice block" data-tone="warn">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="flex items-center gap-2 text-[14px] font-medium">
                        <StatusGlyph state="degraded" size={9} />
                        Backup codes
                      </h3>
                      <p className="pg-muted mt-0.5 text-[13px]">
                        Each code signs you in once if you lose your device. Save them now; Uptime
                        does not show them again.
                      </p>
                    </div>
                    <CopyButton value={backupCodes.join("\n")} label="Copy all backup codes" text="Copy all" />
                  </div>
                  <ul className="mt-3 grid grid-cols-2 gap-1.5 font-mono text-[13px] tabular-nums sm:grid-cols-5">
                    {backupCodes.map((code) => (
                      <li
                        key={code}
                        className="rounded-[2px] border px-2 py-1.5 text-center"
                        style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)" }}
                      >
                        {code}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {enabled && (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="pg-muted text-[13.5px]">Sign-ins ask for a code from your authenticator app.</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => openPasswordAction("regenerate")}
                      className="pg-btn pg-btn--secondary"
                    >
                      New backup codes
                    </button>
                    <button
                      type="button"
                      onClick={() => openPasswordAction("disable")}
                      className="pg-btn pg-btn--danger"
                    >
                      Turn off two-factor
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </SettingsRow>

        {/* Password */}
        {passwordLogin && (
          <SettingsRow
            id="password-title"
            title="Password"
            help="Change the password you sign in with. Accounts that only use single sign-on have no password here."
          >
            <form onSubmit={handleChangePassword} className="pg-panel" aria-busy={pwBusy}>
              <div className="pg-panel__body space-y-4">
                {pwDone && <Notice tone="up">{pwDone}</Notice>}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label htmlFor="pw-current" className="pg-label">
                      Current password
                    </label>
                    <input
                      id="pw-current"
                      type="password"
                      required
                      autoComplete="current-password"
                      value={currentPw}
                      onChange={(e) => setCurrentPw(e.target.value)}
                      aria-invalid={pwErr ? true : undefined}
                      aria-describedby={pwErr ? "pw-error" : undefined}
                      className="pg-input"
                    />
                  </div>
                  <div>
                    <label htmlFor="pw-new" className="pg-label">
                      New password
                    </label>
                    <input
                      id="pw-new"
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={newPw}
                      onChange={(e) => setNewPw(e.target.value)}
                      aria-describedby="pw-new-hint"
                      className="pg-input"
                    />
                    <p id="pw-new-hint" className="pg-hint">
                      At least 8 characters.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="pw-repeat" className="pg-label">
                      Repeat new password
                    </label>
                    <input
                      id="pw-repeat"
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={repeatPw}
                      onChange={(e) => {
                        setRepeatPw(e.target.value);
                        setPwMismatch(false);
                      }}
                      aria-invalid={pwMismatch ? true : undefined}
                      aria-describedby={pwMismatch ? "pw-repeat-error" : undefined}
                      className="pg-input"
                    />
                    {pwMismatch && (
                      <p id="pw-repeat-error" role="alert" className="pg-field-error">
                        The two passwords do not match.
                      </p>
                    )}
                  </div>
                </div>
                {pwErr && (
                  <div id="pw-error" role="alert" className="pg-notice" data-tone="down">
                    <StatusGlyph state="down" size={9} />
                    <span>{pwErr}</span>
                  </div>
                )}
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <label className="flex min-h-[36px] cursor-pointer items-center gap-2.5 text-[13.5px]">
                    <input
                      type="checkbox"
                      checked={signOutOthers}
                      onChange={(e) => setSignOutOthers(e.target.checked)}
                      className="pg-check"
                    />
                    <span>Sign out every other device</span>
                  </label>
                  <button type="submit" disabled={pwBusy} className="pg-btn pg-btn--primary">
                    {pwBusy ? "Saving..." : "Change password"}
                  </button>
                </div>
              </div>
            </form>
          </SettingsRow>
        )}

        {/* Signed-in devices */}
        <SettingsRow
          id="sessions-title"
          title="Signed-in devices"
          help="Browsers signed in to your account. Sign out any device you do not recognise, then change your password."
        >
          <div className="pg-panel overflow-hidden">
            <div className="pg-panel__head">
              <span className="pg-muted text-[12.5px]">
                {sessions ? (
                  <>
                    <span className="pg-num" style={{ color: "var(--p-ink)" }}>
                      {sessions.length}
                    </span>{" "}
                    {sessions.length === 1 ? "session" : "sessions"}
                  </>
                ) : (
                  "Loading sessions"
                )}
              </span>
              {sessions && sessions.length > 1 && (
                <button
                  type="button"
                  onClick={() => revokeSession("others")}
                  disabled={sessionBusy !== null}
                  className="pg-btn pg-btn--secondary pg-btn--compact"
                >
                  <LogOut aria-hidden="true" />
                  <span>{sessionBusy === "others" ? "Signing out..." : "Sign out other devices"}</span>
                </button>
              )}
            </div>
            {sessionsErr && (
              <div role="alert" className="pg-panel-msg" data-tone="down">
                <span>{sessionsErr}</span>
                <button type="button" onClick={loadSessions} className="pg-btn pg-btn--secondary pg-btn--compact">
                  Try again
                </button>
              </div>
            )}
            {sessions === null ? (
              <ul aria-busy="true" aria-label="Loading sessions">
                {[0, 1].map((i) => (
                  <li key={i} className="flex items-center gap-4 border-b px-4 py-3 last:border-b-0" style={{ borderColor: "var(--p-line)" }}>
                    <div className="pg-skeleton h-3.5 w-40" />
                    <div className="pg-skeleton h-3.5 w-24" />
                    <div className="pg-skeleton ml-auto h-3.5 w-16" />
                  </li>
                ))}
              </ul>
            ) : sessions.length === 0 ? (
              <EmptyState icon={Monitor} title="No sessions found">
                Sessions appear here for each browser that signs in to your account.
              </EmptyState>
            ) : (
              <table className="pg-table pg-rtable">
                <thead>
                  <tr>
                    <th scope="col" className="pl-4">Device</th>
                    <th scope="col">IP address</th>
                    <th scope="col">Signed in</th>
                    <th scope="col">Last active</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((row) => {
                    const current = row.id === currentSessionId;
                    return (
                      <tr key={row.id}>
                        <td className="pg-cell-lead pl-4">
                          <span className="flex items-center gap-2" title={row.userAgent ?? undefined}>
                            <span className="truncate font-medium">{deviceName(row.userAgent)}</span>
                            {current && (
                              <span className="pg-badge shrink-0" data-state="up">
                                <StatusGlyph state="up" size={8} />
                                This device
                              </span>
                            )}
                          </span>
                        </td>
                        <td data-label="IP address" className="pg-num pg-muted">
                          {row.ipAddress || "Unknown"}
                        </td>
                        <td data-label="Signed in" className="pg-muted">
                          <span title={formatDateTime(isoOf(row.createdAt))}>{relativeTime(isoOf(row.createdAt))}</span>
                        </td>
                        <td data-label="Last active" className="pg-muted">
                          <span title={formatDateTime(isoOf(row.updatedAt))}>{relativeTime(isoOf(row.updatedAt))}</span>
                        </td>
                        <td className="pg-cell-act">
                          {!current && (
                            <button
                              type="button"
                              onClick={() => revokeSession(row)}
                              disabled={sessionBusy !== null}
                              aria-label={`Sign out ${deviceName(row.userAgent)}, last active ${relativeTime(isoOf(row.updatedAt))}`}
                              data-tip="Sign out this device"
                              data-tip-side="top"
                              className="pg-icon-btn"
                            >
                              <LogOut />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </SettingsRow>

        {/* Organization API tokens */}
        {isOrgAdmin && (
          <SettingsRow
            id="tokens-title"
            title="API tokens"
            help={
              <>
                Authenticate the <code className="font-mono text-[12.5px]">uptime</code> CLI, CI
                pipelines and other automation against this workspace.
              </>
            }
          >
            <div className="pg-panel overflow-hidden">
              <div className="pg-panel__head">
                <span className="pg-muted text-[12.5px]">
                  {tokens ? (
                    <>
                      <span className="pg-num" style={{ color: "var(--p-ink)" }}>
                        {tokens.length}
                      </span>{" "}
                      {tokens.length === 1 ? "token" : "tokens"}
                    </>
                  ) : (
                    "Loading tokens"
                  )}
                </span>
                <button type="button" onClick={openCreateToken} className="pg-btn pg-btn--primary pg-btn--compact">
                  <span>Create token</span>
                  <ArrowGlyph />
                </button>
              </div>

              {tokensErr && (
                <div role="alert" className="pg-panel-msg" data-tone="down">
                  <span>{tokensErr}</span>
                  <button type="button" onClick={loadTokens} className="pg-btn pg-btn--secondary pg-btn--compact">
                    Try again
                  </button>
                </div>
              )}

              {tokens === null ? (
                <ul aria-busy="true" aria-label="Loading tokens">
                  {[0, 1].map((i) => (
                    <li key={i} className="flex items-center gap-4 border-b px-4 py-3 last:border-b-0" style={{ borderColor: "var(--p-line)" }}>
                      <div className="pg-skeleton h-3.5 w-44" />
                      <div className="pg-skeleton h-3.5 w-16" />
                      <div className="pg-skeleton ml-auto h-3.5 w-24" />
                    </li>
                  ))}
                </ul>
              ) : tokens.length === 0 ? (
                <EmptyState
                  icon={KeyRound}
                  title="No API tokens"
                  action={
                    <button type="button" onClick={openCreateToken} className="pg-btn pg-btn--secondary">
                      Create token
                    </button>
                  }
                >
                  Create a token to sync monitors from Git with the uptime CLI or call the API from CI.
                </EmptyState>
              ) : (
                <table className="pg-table pg-rtable">
                  <thead>
                    <tr>
                      <th scope="col" className="pl-4">Name</th>
                      <th scope="col">Role</th>
                      <th scope="col">Prefix</th>
                      <th scope="col">Created</th>
                      <th scope="col">Expires</th>
                      <th scope="col">Last used</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokens.map((t) => {
                      const expired = t.expires_at ? new Date(t.expires_at).getTime() < Date.now() : false;
                      return (
                        <tr key={t.id}>
                          <td className="pg-cell-lead pl-4">
                            <span className="block truncate font-medium">{t.name}</span>
                          </td>
                          <td data-label="Role" className="capitalize">
                            {t.role}
                          </td>
                          <td data-label="Prefix">
                            <span className="pg-chip" title="Token prefix">
                              {t.token_prefix}...
                            </span>
                          </td>
                          <td data-label="Created" className="pg-muted">
                            <span title={formatDateTime(t.created_at)}>{relativeTime(t.created_at)}</span>
                          </td>
                          <td data-label={expired ? "Expired" : "Expires"}>
                            {expired ? (
                              <span className="pg-state" data-state="down" title={t.expires_at ? formatDateTime(t.expires_at) : undefined}>
                                <StatusGlyph state="down" size={9} />
                                Expired
                              </span>
                            ) : (
                              <span className="pg-muted" title={t.expires_at ? formatDateTime(t.expires_at) : undefined}>
                                {t.expires_at ? new Date(t.expires_at).toLocaleDateString() : "Never"}
                              </span>
                            )}
                          </td>
                          <td data-label="Last used" className="pg-muted">
                            <span title={t.last_used_at ? formatDateTime(t.last_used_at) : undefined}>
                              {t.last_used_at ? relativeTime(t.last_used_at) : "Never"}
                            </span>
                          </td>
                          <td className="pg-cell-act">
                            <button
                              type="button"
                              onClick={() => {
                                setRevokeErr(null);
                                setToRevoke(t);
                              }}
                              aria-label={`Revoke token ${t.name}`}
                              data-tip="Revoke token"
                              data-tip-side="top"
                              className="pg-icon-btn"
                            >
                              <Trash2 />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </SettingsRow>
        )}

        {/* Declarative CLI sync and Prometheus scraping */}
        <SettingsRow
          id="cli-title"
          title="Sync config from the CLI"
          help={
            <>
              Keep monitors in Git and reconcile drift with{" "}
              <code className="font-mono text-[12.5px]">uptime diff</code> and{" "}
              <code className="font-mono text-[12.5px]">uptime apply</code>.
            </>
          }
        >
          <CodeBlock label="shell" value={cliSnippet} copyLabel="Copy CLI commands" />
        </SettingsRow>

        <SettingsRow
          id="prom-title"
          title="Prometheus scrape config"
          help={
            <>
              <code className="font-mono text-[12.5px]">/metrics</code> exposes monitor health,
              per-region latency, 24h uptime ratios, probe health and open incidents. Protect it
              with <code className="font-mono text-[12.5px]">METRICS_TOKEN</code> in production.
            </>
          }
        >
          <CodeBlock label="prometheus.yml" value={promSnippet} copyLabel="Copy Prometheus config" />
        </SettingsRow>
      </div>

      <Dialog
        open={tokenDialog}
        onClose={() => setTokenDialog(false)}
        title={revealToken ? "Copy your new token" : "Create API token"}
        description={
          revealToken
            ? "Uptime shows this token once. Store it in your secret manager before you close this."
            : "Tokens act on this workspace with the role you choose, never above your own role and never with server admin rights."
        }
        width={revealToken ? 600 : undefined}
      >
        {revealToken ? (
          <div className="space-y-4">
            <SecretRow id="new-token" label="API token" value={revealToken} />
            <div className="flex justify-end">
              <button type="button" onClick={() => setTokenDialog(false)} className="pg-btn pg-btn--primary">
                I saved the token
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateToken} className="space-y-4">
            <div>
              <label htmlFor="tok-name" className="pg-label">
                Token name
              </label>
              <input
                id="tok-name"
                type="text"
                required
                autoFocus
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder="GitHub Actions config sync"
                className="pg-input"
              />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="tok-role" className="pg-label">
                  Role
                </label>
                <select
                  id="tok-role"
                  value={tokenRole}
                  onChange={(e) => setTokenRole(e.target.value)}
                  className="pg-select"
                >
                  <option value="admin">Admin (full read and write)</option>
                  <option value="member">Member (create and edit monitors only)</option>
                </select>
              </div>
              <div>
                <label htmlFor="tok-exp" className="pg-label">
                  Expires after (days)
                </label>
                <input
                  id="tok-exp"
                  type="number"
                  min={1}
                  max={3650}
                  inputMode="numeric"
                  value={expiresDays}
                  onChange={(e) => setExpiresDays(e.target.value)}
                  aria-describedby="tok-exp-hint"
                  className="pg-input font-mono tabular-nums"
                />
                <p id="tok-exp-hint" className="pg-hint">
                  Leave empty for a token that never expires.
                </p>
              </div>
            </div>
            {tokenErr && <Notice tone="down">{tokenErr}</Notice>}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setTokenDialog(false)} className="pg-btn pg-btn--secondary">
                Cancel
              </button>
              <button type="submit" disabled={creatingToken} className="pg-btn pg-btn--primary">
                {creatingToken ? "Creating..." : "Create token"}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog
        open={toRevoke !== null}
        onClose={() => setToRevoke(null)}
        title="Revoke token"
        description={
          toRevoke
            ? `Any CLI run or CI job that uses ${toRevoke.name} starts failing right away.`
            : undefined
        }
      >
        {revokeErr && (
          <div className="mb-4">
            <Notice tone="down">{revokeErr}</Notice>
          </div>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={() => setToRevoke(null)} className="pg-btn pg-btn--secondary">
            Cancel
          </button>
          <button type="button" onClick={handleRevokeToken} disabled={revoking} className="pg-btn pg-btn--danger">
            {revoking ? "Revoking..." : "Revoke token"}
          </button>
        </div>
      </Dialog>

      <Dialog
        open={passwordAction !== null}
        onClose={() => setPasswordAction(null)}
        title={passwordAction === "regenerate" ? "Generate new backup codes" : "Turn off two-factor"}
        description={
          passwordAction === "regenerate"
            ? "Your current backup codes stop working and a new set appears on this page."
            : "Sign-ins will only need your password. Your backup codes stop working."
        }
      >
        <form onSubmit={handlePasswordAction} className="space-y-4">
          <div>
            <label htmlFor="totp-confirm-pw" className="pg-label">
              Confirm your password
            </label>
            <input
              id="totp-confirm-pw"
              type="password"
              required
              autoFocus
              autoComplete="current-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              aria-invalid={passwordErr ? true : undefined}
              aria-describedby={passwordErr ? "totp-confirm-error" : undefined}
              className="pg-input"
            />
            {passwordErr && (
              <p id="totp-confirm-error" role="alert" className="pg-field-error">
                {passwordErr}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setPasswordAction(null)} className="pg-btn pg-btn--secondary">
              Cancel
            </button>
            {passwordAction === "regenerate" ? (
              <button type="submit" disabled={totpBusy} className="pg-btn pg-btn--primary">
                {totpBusy ? "Generating..." : "Generate new codes"}
              </button>
            ) : (
              <button type="submit" disabled={totpBusy} className="pg-btn pg-btn--danger">
                {totpBusy ? "Turning off..." : "Turn off two-factor"}
              </button>
            )}
          </div>
        </form>
      </Dialog>
    </div>
  );
}
