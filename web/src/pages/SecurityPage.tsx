import {
  Check,
  Copy,
  KeyRound,
  MoreHorizontal,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import QRCode from "qrcode";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import { Dialog } from "../components/Dialog";
import { EmptyState } from "../components/EmptyState";
import { Menu } from "../components/Menu";
import { PageHeader } from "../components/PageHeader";
import {
  type ApiTokenItem,
  type AuthMeResponse,
  type CreateApiTokenResponse,
  api,
} from "../lib/api";
import { authClient } from "../lib/auth-client";
import { relativeTime } from "../lib/time";

/** Copies `value`; shows "Copied" for a moment. With `text` it is a compact labelled button, otherwise an icon button. */
function CopyButton({ value, label, text }: { value: string; label: string; text?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const onClick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 1800);
  };
  const Icon = state === "copied" ? Check : Copy;
  const status = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : null;
  return (
    <>
      {text ? (
        <button type="button" onClick={onClick} className="pg-btn pg-btn--secondary pg-btn--compact shrink-0">
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{status ?? text}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={onClick}
          aria-label={status ? `${status}: ${label}` : label}
          title={label}
          className="pg-icon-btn shrink-0"
        >
          <Icon className="h-4 w-4" style={state === "copied" ? { color: "var(--p-accent)" } : undefined} />
        </button>
      )}
      <span className="sr-only" aria-live="polite">
        {status ?? ""}
      </span>
    </>
  );
}

function SecretRow({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div>
      <div id={id} className="pg-label">
        {label}
      </div>
      <div
        className="flex items-center gap-1 rounded-[4px] border pl-3"
        style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)" }}
      >
        <code
          aria-labelledby={id}
          className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap py-2.5 font-mono text-[13px]"
          style={{ color: "var(--p-accent)" }}
        >
          {value}
        </code>
        <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

function Notice({ tone, children }: { tone: "up" | "down"; children: ReactNode }) {
  return (
    <div
      role={tone === "down" ? "alert" : "status"}
      className="rounded-[4px] border px-4 py-3 text-[14px]"
      style={{
        color: `var(--st-${tone})`,
        borderColor: `var(--st-${tone}-line)`,
        backgroundColor: `var(--st-${tone}-bg)`,
      }}
    >
      {children}
    </div>
  );
}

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

  return (
    <div className="pg-enter space-y-6">
      <PageHeader
        title="Security and API"
        description="Protect your account with two-factor authentication, issue API tokens for CLI and CI sync, and point Prometheus at Uptime."
      />

      {/* Two-factor authentication */}
      <section aria-labelledby="tfa-title" className="pg-panel space-y-5 p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            {enabled ? (
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" style={{ color: "var(--st-up)" }} aria-hidden="true" />
            ) : (
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" style={{ color: "var(--st-warn)" }} aria-hidden="true" />
            )}
            <div>
              <h2 id="tfa-title" className="pg-section-title">
                Two-factor authentication
              </h2>
              <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
                Time-based codes from 1Password, Bitwarden, Authy, Google Authenticator or any
                TOTP app.
              </p>
            </div>
          </div>
          <span
            className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-[4px] border px-2.5 py-1 text-[13px] font-medium"
            style={
              enabled
                ? { color: "var(--st-up)", borderColor: "var(--st-up-line)", backgroundColor: "var(--st-up-bg)" }
                : { color: "var(--st-warn)", borderColor: "var(--st-warn-line)", backgroundColor: "var(--st-warn-bg)" }
            }
          >
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: "currentColor" }} />
            {enabled ? "On" : "Off"}
          </span>
        </div>

        {totpMsg && <Notice tone="up">{totpMsg}</Notice>}
        {totpErr && <Notice tone="down">{totpErr}</Notice>}

        {!enabled && !totpUri && (
          <form
            onSubmit={handleStartEnable2FA}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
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
          <div
            className="grid grid-cols-1 gap-6 border-t pt-5 md:grid-cols-[220px_1fr]"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div className="flex flex-col items-center gap-2">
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

            <div className="space-y-5">
              <ol className="space-y-1.5 text-[14px]" style={{ color: "var(--p-muted)" }}>
                <li>
                  <span className="font-medium" style={{ color: "var(--p-ink)" }}>1.</span> Scan the
                  QR code with your authenticator app, or enter the key below.
                </li>
                <li>
                  <span className="font-medium" style={{ color: "var(--p-ink)" }}>2.</span> Type the
                  6-digit code it shows to turn two-factor on.
                </li>
              </ol>

              {secretMatch && <SecretRow id="totp-secret" label="Setup key" value={secretMatch} />}

              <form
                onSubmit={handleVerifyEnable2FA}
                className="flex flex-col gap-3 sm:flex-row sm:items-end"
              >
                <div className="w-full sm:max-w-[220px]">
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
          <div
            className="rounded-[6px] border p-4"
            style={{ borderColor: "var(--st-warn-line)", backgroundColor: "var(--st-warn-bg)" }}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-medium" style={{ color: "var(--st-warn)" }}>
                  Backup codes
                </h3>
                <p className="mt-0.5 text-[14px]" style={{ color: "var(--p-muted)" }}>
                  Each code signs you in once if you lose your device. Save them now; Uptime
                  does not show them again.
                </p>
              </div>
              <CopyButton value={backupCodes.join("\n")} label="Copy all backup codes" text="Copy all" />
            </div>
            <ul className="mt-3 grid grid-cols-2 gap-2 font-mono text-[13px] tabular-nums sm:grid-cols-5">
              {backupCodes.map((code) => (
                <li
                  key={code}
                  className="rounded-[4px] border px-2.5 py-1.5 text-center"
                  style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)" }}
                >
                  {code}
                </li>
              ))}
            </ul>
          </div>
        )}

        {enabled && (
          <div
            className="flex flex-col gap-3 border-t pt-5 sm:flex-row sm:items-center sm:justify-between"
            style={{ borderColor: "var(--p-line)" }}
          >
            <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
              Sign-ins ask for a code from your authenticator app.
            </p>
            <div className="flex flex-wrap gap-2 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => openPasswordAction("regenerate")}
                className="pg-btn pg-btn--secondary pg-btn--compact"
              >
                New backup codes
              </button>
              <button
                type="button"
                onClick={() => openPasswordAction("disable")}
                className="pg-btn pg-btn--danger pg-btn--compact"
              >
                Turn off two-factor
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Organization API tokens */}
      {isOrgAdmin && (
        <section aria-labelledby="tokens-title" className="pg-panel overflow-hidden">
          <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-6">
            <div className="flex items-start gap-3">
              <KeyRound className="mt-0.5 h-5 w-5 shrink-0" style={{ color: "var(--p-accent)" }} aria-hidden="true" />
              <div>
                <h2 id="tokens-title" className="pg-section-title">
                  API tokens
                </h2>
                <p className="mt-1 text-[14px]" style={{ color: "var(--p-muted)" }}>
                  Authenticate the <code className="font-mono text-[13px]">uptime</code> CLI, CI
                  pipelines and other automation against this workspace.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setTokenErr(null);
                setRevealToken(null);
                setTokenDialog(true);
              }}
              className="pg-btn pg-btn--primary shrink-0"
            >
              <span>Create token</span>
              <ArrowGlyph />
            </button>
          </div>

          {tokensErr && (
            <p role="alert" className="px-5 pb-3 text-[14px] sm:px-6" style={{ color: "var(--st-down)" }}>
              {tokensErr}
            </p>
          )}

          {tokens === null ? (
            <ul aria-busy="true" aria-label="Loading tokens">
              {[0, 1].map((i) => (
                <li key={i} className="space-y-2 border-t px-5 py-4 sm:px-6" style={{ borderColor: "var(--p-line)" }}>
                  <div className="pg-skeleton h-4 w-48" />
                  <div className="pg-skeleton h-3.5 w-72 max-w-full" />
                </li>
              ))}
            </ul>
          ) : tokens.length === 0 ? (
            <div className="border-t p-4" style={{ borderColor: "var(--p-line)" }}>
              <EmptyState icon={KeyRound} title="No API tokens">
                Create a token to sync monitors from Git with the uptime CLI or call the API
                from CI.
              </EmptyState>
            </div>
          ) : (
            <ul className="divide-y border-t" style={{ borderColor: "var(--p-line)" }}>
              {tokens.map((t) => {
                const expired = t.expires_at ? new Date(t.expires_at).getTime() < Date.now() : false;
                return (
                  <li
                    key={t.id}
                    className="flex items-start gap-3 px-5 py-4 sm:px-6"
                    style={{ borderColor: "var(--p-line)" }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-medium">{t.name}</span>
                        <span className="pg-chip" title="Token prefix">
                          {t.token_prefix}...
                        </span>
                        <span className="pg-chip capitalize">{t.role}</span>
                        {expired && (
                          <span className="pg-chip" style={{ color: "var(--st-down)" }}>
                            Expired
                          </span>
                        )}
                      </div>
                      <dl
                        className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-[13px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        <div className="flex gap-1">
                          <dt>Created</dt>
                          <dd title={new Date(t.created_at).toLocaleString()}>{relativeTime(t.created_at)}</dd>
                        </div>
                        <div className="flex gap-1">
                          <dt>Last used</dt>
                          <dd title={t.last_used_at ? new Date(t.last_used_at).toLocaleString() : undefined}>
                            {t.last_used_at ? relativeTime(t.last_used_at) : "never"}
                          </dd>
                        </div>
                        <div className="flex gap-1">
                          <dt>{expired ? "Expired" : "Expires"}</dt>
                          <dd>{t.expires_at ? new Date(t.expires_at).toLocaleDateString() : "never"}</dd>
                        </div>
                      </dl>
                    </div>
                    <Menu
                      label={`Actions for token ${t.name}`}
                      triggerLabel={`More actions for ${t.name}`}
                      triggerClassName="pg-icon-btn"
                      align="end"
                      items={[
                        {
                          label: "Revoke token",
                          icon: Trash2,
                          danger: true,
                          onSelect: () => {
                            setRevokeErr(null);
                            setToRevoke(t);
                          },
                        },
                      ]}
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </Menu>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* Declarative CLI sync and Prometheus scraping */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section aria-labelledby="cli-title" className="pg-panel flex min-w-0 flex-col gap-3 p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <h2 id="cli-title" className="pg-section-title">
              Sync config from the CLI
            </h2>
            <CopyButton value={cliSnippet} label="Copy CLI commands" text="Copy" />
          </div>
          <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
            Keep monitors in Git and reconcile drift with{" "}
            <code className="font-mono text-[13px]">uptime diff</code> and{" "}
            <code className="font-mono text-[13px]">uptime apply</code>.
          </p>
          <pre
            className="overflow-x-auto rounded-[4px] border p-3.5 font-mono text-[13px] leading-[1.55]"
            style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)", color: "var(--p-ink)" }}
          >
            {cliSnippet}
          </pre>
        </section>

        <section aria-labelledby="prom-title" className="pg-panel flex min-w-0 flex-col gap-3 p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <h2 id="prom-title" className="pg-section-title">
              Prometheus scrape config
            </h2>
            <CopyButton value={promSnippet} label="Copy Prometheus config" text="Copy" />
          </div>
          <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
            <code className="font-mono text-[13px]">/metrics</code> exposes monitor health,
            per-region latency, 24h uptime ratios, probe health and open incidents. Protect it
            with <code className="font-mono text-[13px]">METRICS_TOKEN</code> in production.
          </p>
          <pre
            className="overflow-x-auto rounded-[4px] border p-3.5 font-mono text-[13px] leading-[1.55]"
            style={{ borderColor: "var(--p-line)", backgroundColor: "var(--p-bg)", color: "var(--p-ink)" }}
          >
            {promSnippet}
          </pre>
        </section>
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
                <p id="tok-exp-hint" className="mt-1.5 text-[13px]" style={{ color: "var(--p-muted)" }}>
                  Leave empty for a token that never expires.
                </p>
              </div>
            </div>
            {tokenErr && (
              <p role="alert" className="text-[14px]" style={{ color: "var(--st-down)" }}>
                {tokenErr}
              </p>
            )}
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
          <p role="alert" className="mb-3 text-[14px]" style={{ color: "var(--st-down)" }}>
            {revokeErr}
          </p>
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
              className="pg-input"
            />
          </div>
          {passwordErr && (
            <p role="alert" className="text-[14px]" style={{ color: "var(--st-down)" }}>
              {passwordErr}
            </p>
          )}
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
