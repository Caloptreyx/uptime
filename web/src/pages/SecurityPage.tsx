import {
  Check,
  Copy,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
} from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { ArrowGlyph } from "../components/BrandMark";
import {
  type ApiTokenItem,
  type AuthMeResponse,
  type CreateApiTokenResponse,
  api,
} from "../lib/api";
import { authClient } from "../lib/auth-client";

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
  const [disablePassword, setDisablePassword] = useState("");
  const [totpBusy, setTotpBusy] = useState(false);
  const [totpMsg, setTotpMsg] = useState<string | null>(null);
  const [totpErr, setTotpErr] = useState<string | null>(null);

  // API Tokens state
  const [tokens, setTokens] = useState<ApiTokenItem[]>([]);
  const [tokenName, setTokenName] = useState("");
  const [tokenRole, setTokenRole] = useState("admin");
  const [expiresDays, setExpiresDays] = useState("90");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [tokenErr, setTokenErr] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const isOrgAdmin =
    me.is_server_admin ||
    me.active_organization_role === "owner" ||
    me.active_organization_role === "admin";

  const loadTokens = () => {
    if (!isOrgAdmin) return;
    api<ApiTokenItem[]>("/api/v1/tokens").then(setTokens).catch(() => {});
  };

  useEffect(loadTokens, [isOrgAdmin, me.active_organization_id]);

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleStartEnable2FA = async (e: React.FormEvent) => {
    e.preventDefault();
    setTotpErr(null);
    setTotpMsg(null);
    setTotpBusy(true);
    try {
      const res = await authClient.twoFactor.enable({
        password: totpPassword,
      });
      if (res.error) {
        setTotpErr(res.error.message || "Could not initialize 2FA");
        return;
      }
      const totpData = res.data && "totpURI" in res.data ? res.data : null;
      const uri = totpData?.totpURI ?? null;
      setTotpUri(uri);
      setBackupCodes(totpData?.backupCodes ?? []);
      if (uri) {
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

  const handleVerifyEnable2FA = async (e: React.FormEvent) => {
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
      setTotpMsg("Two-factor authentication is now enabled on your account.");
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

  const handleDisable2FA = async (e: React.FormEvent) => {
    e.preventDefault();
    setTotpErr(null);
    setTotpMsg(null);
    setTotpBusy(true);
    try {
      const res = await authClient.twoFactor.disable({
        password: disablePassword,
      });
      if (res.error) {
        setTotpErr(res.error.message || "Could not disable 2FA");
        return;
      }
      setDisablePassword("");
      setBackupCodes([]);
      setTotpMsg("Two-factor authentication disabled.");
      await onRefreshMe();
    } catch (err) {
      setTotpErr(err instanceof Error ? err.message : "Failed to disable 2FA");
    } finally {
      setTotpBusy(false);
    }
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setTokenErr(null);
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
      setTokenName("");
      loadTokens();
    } catch (err) {
      setTokenErr(
        err instanceof Error ? err.message : "Failed to create API token",
      );
    }
  };

  const handleRevokeToken = async (id: string) => {
    if (!confirm("Revoke this API token? Any CLI or CI job using it will fail."))
      return;
    await api(`/api/v1/tokens/${id}`, { method: "DELETE" });
    loadTokens();
  };

  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://pulsegrid.example.com";

  const cliSnippet = `export PULSEGRID_URL="${origin}"
export PULSEGRID_TOKEN="${createdToken ?? "pgk_your_api_token"}"
pulsegrid export --out pulsegrid.json
pulsegrid diff --file pulsegrid.json
pulsegrid apply --file pulsegrid.json`;

  const promSnippet = `scrape_configs:
  - job_name: pulsegrid
    metrics_path: /metrics
    # authorization:
    #   credentials: "<METRICS_TOKEN>"
    static_configs:
      - targets: ["${origin.replace(/^https?:\/\//, "")}"]`;

  const secretMatch = totpUri?.match(/secret=([A-Z2-7]+)/i)?.[1] ?? null;

  return (
    <div className="pg-enter space-y-6">
      <div>
        <h1 className="text-[28px] leading-[1.1] sm:text-[34px]">
          Security &amp; API access
        </h1>
        <p
          className="mt-1.5 text-[15px]"
          style={{ color: "var(--p-muted)" }}
        >
          Protect your account with TOTP two-factor authentication, issue API
          tokens for declarative CLI/GitOps sync, and configure Prometheus
          scraping.
        </p>
      </div>

      {/* Section 1: TOTP Two-Factor Authentication */}
      <section className="pg-panel space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {me.user.twoFactorEnabled ? (
              <ShieldCheck
                className="h-5 w-5"
                style={{ color: "var(--st-up)" }}
              />
            ) : (
              <ShieldAlert
                className="h-5 w-5"
                style={{ color: "var(--st-warn)" }}
              />
            )}
            <div>
              <h2 className="text-[17px] font-medium">
                Two-factor authentication (TOTP)
              </h2>
              <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
                Works with 1Password, Bitwarden, Authy, and Google
                Authenticator.
              </p>
            </div>
          </div>

          <span
            className="rounded-[4px] border px-2.5 py-1 font-mono text-[13px]"
            style={
              me.user.twoFactorEnabled
                ? {
                    color: "var(--st-up)",
                    borderColor: "var(--st-up-line)",
                    backgroundColor: "var(--st-up-bg)",
                  }
                : {
                    color: "var(--st-warn)",
                    borderColor: "var(--st-warn-line)",
                    backgroundColor: "var(--st-warn-bg)",
                  }
            }
          >
            {me.user.twoFactorEnabled ? "Enabled" : "Not enabled"}
          </span>
        </div>

        {totpMsg && (
          <div
            role="status"
            className="rounded-[4px] border px-4 py-3 text-[14px]"
            style={{
              color: "var(--st-up)",
              borderColor: "var(--st-up-line)",
              backgroundColor: "var(--st-up-bg)",
            }}
          >
            {totpMsg}
          </div>
        )}

        {totpErr && (
          <div
            role="alert"
            className="rounded-[4px] border px-4 py-3 text-[14px]"
            style={{
              color: "var(--st-down)",
              borderColor: "var(--st-down-line)",
              backgroundColor: "var(--st-down-bg)",
            }}
          >
            {totpErr}
          </div>
        )}

        {!me.user.twoFactorEnabled && !totpUri && (
          <form
            onSubmit={handleStartEnable2FA}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex-1 max-w-sm">
              <label htmlFor="totp-enable-pw" className="pg-label">
                Confirm account password
              </label>
              <input
                id="totp-enable-pw"
                type="password"
                required
                autoComplete="current-password"
                value={totpPassword}
                onChange={(e) => setTotpPassword(e.target.value)}
                placeholder="Enter your password"
                className="pg-input"
              />
            </div>
            <button
              type="submit"
              disabled={totpBusy}
              className="pg-btn pg-btn--primary"
            >
              <span>{totpBusy ? "Generating..." : "Set up TOTP 2FA"}</span>
              {!totpBusy && <ArrowGlyph />}
            </button>
          </form>
        )}

        {totpUri && (
          <div
            className="grid grid-cols-1 gap-6 rounded-[6px] border p-5 md:grid-cols-[220px_1fr]"
            style={{
              borderColor: "var(--p-line)",
              backgroundColor: "var(--p-bg)",
            }}
          >
            <div className="flex flex-col items-center justify-center gap-2">
              {qrDataUrl && (
                <img
                  src={qrDataUrl}
                  alt="Scan this QR code with your TOTP authenticator app"
                  className="h-[200px] w-[200px] rounded-[4px] bg-white p-2"
                />
              )}
              <span
                className="font-mono text-[12px]"
                style={{ color: "var(--p-muted)" }}
              >
                Scan with authenticator
              </span>
            </div>

            <div className="space-y-4">
              {secretMatch && (
                <div>
                  <div className="pg-label">Manual setup key</div>
                  <div className="flex items-center gap-2">
                    <code
                      className="flex-1 overflow-x-auto rounded-[4px] border px-3 py-2 font-mono text-[13px]"
                      style={{
                        borderColor: "var(--p-line)",
                        backgroundColor: "var(--p-surface)",
                        color: "var(--p-accent)",
                      }}
                    >
                      {secretMatch}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText("secret", secretMatch)}
                      aria-label="Copy TOTP secret"
                      className="pg-btn pg-btn--secondary h-11 w-11 p-0"
                    >
                      {copiedKey === "secret" ? (
                        <Check className="h-4 w-4" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <form
                onSubmit={handleVerifyEnable2FA}
                className="flex flex-col gap-3 sm:flex-row sm:items-end"
              >
                <div className="flex-1 max-w-xs">
                  <label htmlFor="totp-verify-code" className="pg-label">
                    Enter 6-digit verification code
                  </label>
                  <input
                    id="totp-verify-code"
                    type="text"
                    required
                    inputMode="numeric"
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value)}
                    placeholder="123456"
                    className="pg-input font-mono tracking-[0.14em]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={totpBusy}
                  className="pg-btn pg-btn--primary"
                >
                  <span>{totpBusy ? "Verifying..." : "Verify & activate"}</span>
                  {!totpBusy && <ArrowGlyph />}
                </button>
              </form>
            </div>
          </div>
        )}

        {backupCodes.length > 0 && (
          <div
            className="rounded-[6px] border p-4"
            style={{
              borderColor: "var(--st-warn-line)",
              backgroundColor: "var(--st-warn-bg)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="text-[14px] font-medium"
                style={{ color: "var(--st-warn)" }}
              >
                Save these single-use backup recovery codes now
              </div>
              <button
                type="button"
                onClick={() => copyText("backup", backupCodes.join("\n"))}
                className="pg-btn pg-btn--secondary pg-btn--compact"
              >
                {copiedKey === "backup" ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>
                  {copiedKey === "backup" ? "Copied" : "Copy all codes"}
                </span>
              </button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-[13px] sm:grid-cols-5">
              {backupCodes.map((code) => (
                <code
                  key={code}
                  className="rounded-[4px] border px-2.5 py-1.5 text-center"
                  style={{
                    borderColor: "var(--p-line)",
                    backgroundColor: "var(--p-bg)",
                  }}
                >
                  {code}
                </code>
              ))}
            </div>
          </div>
        )}

        {me.user.twoFactorEnabled && (
          <form
            onSubmit={handleDisable2FA}
            className="flex flex-col gap-3 border-t pt-5 sm:flex-row sm:items-end"
            style={{ borderColor: "var(--p-line)" }}
          >
            <div className="flex-1 max-w-sm">
              <label htmlFor="totp-disable-pw" className="pg-label">
                Password to disable 2FA
              </label>
              <input
                id="totp-disable-pw"
                type="password"
                required
                autoComplete="current-password"
                value={disablePassword}
                onChange={(e) => setDisablePassword(e.target.value)}
                placeholder="Confirm password"
                className="pg-input"
              />
            </div>
            <button
              type="submit"
              disabled={totpBusy}
              className="pg-btn pg-btn--danger"
            >
              Disable 2FA
            </button>
          </form>
        )}
      </section>

      {/* Section 2: Organization API Tokens */}
      {isOrgAdmin && (
        <section className="pg-panel space-y-5 p-6">
          <div className="flex items-center gap-2.5">
            <KeyRound
              className="h-5 w-5"
              style={{ color: "var(--p-accent)" }}
            />
            <div>
              <h2 className="text-[17px] font-medium">
                Organization API tokens
              </h2>
              <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
                Authenticate <code className="font-mono">pulsegrid</code> CLI
                config sync, CI/CD pipelines, and external automation.
              </p>
            </div>
          </div>

          <form
            onSubmit={handleCreateToken}
            className="grid grid-cols-1 gap-4 md:grid-cols-4 md:items-end"
          >
            <div className="md:col-span-2">
              <label htmlFor="tok-name" className="pg-label">
                Token name
              </label>
              <input
                id="tok-name"
                type="text"
                required
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder="GitHub Actions Config Sync"
                className="pg-input"
              />
            </div>
            <div>
              <label htmlFor="tok-role" className="pg-label">
                Role scope
              </label>
              <select
                id="tok-role"
                value={tokenRole}
                onChange={(e) => setTokenRole(e.target.value)}
                className="pg-input"
              >
                <option value="admin">Admin (read &amp; write)</option>
                <option value="member">Member (read-only)</option>
              </select>
            </div>
            <div>
              <label htmlFor="tok-exp" className="pg-label">
                Expires (days, blank = never)
              </label>
              <input
                id="tok-exp"
                type="number"
                min={1}
                max={3650}
                value={expiresDays}
                onChange={(e) => setExpiresDays(e.target.value)}
                placeholder="90"
                className="pg-input font-mono"
              />
            </div>
            <div className="md:col-span-4">
              {tokenErr && (
                <p
                  role="alert"
                  className="mb-3 text-[14px]"
                  style={{ color: "var(--st-down)" }}
                >
                  {tokenErr}
                </p>
              )}
              <button type="submit" className="pg-btn pg-btn--primary">
                <span>Generate API token</span>
                <ArrowGlyph />
              </button>
            </div>
          </form>

          {createdToken && (
            <div
              className="rounded-[6px] border p-4"
              style={{
                borderColor: "var(--st-up-line)",
                backgroundColor: "var(--st-up-bg)",
              }}
            >
              <div
                className="text-[14px] font-medium"
                style={{ color: "var(--st-up)" }}
              >
                Copy your API token now — it will not be shown again
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <code
                  className="flex-1 overflow-x-auto rounded-[4px] border px-3 py-2.5 font-mono text-[13px]"
                  style={{
                    borderColor: "var(--p-line)",
                    backgroundColor: "var(--p-bg)",
                    color: "var(--p-accent)",
                  }}
                >
                  {createdToken}
                </code>
                <button
                  type="button"
                  onClick={() => copyText("new-token", createdToken)}
                  aria-label="Copy new API token"
                  className="pg-btn pg-btn--secondary h-11 w-11 p-0"
                >
                  {copiedKey === "new-token" ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>
          )}

          {tokens.length > 0 && (
            <div
              className="divide-y rounded-[6px] border"
              style={{ borderColor: "var(--p-line)" }}
            >
              {tokens.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                  style={{ borderColor: "var(--p-line)" }}
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-medium">{t.name}</span>
                      <span className="pg-chip">{t.token_prefix}...</span>
                      <span className="pg-chip capitalize">{t.role}</span>
                    </div>
                    <div
                      className="mt-1 font-mono text-[12px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      Created {new Date(t.created_at).toLocaleDateString()}
                      {t.last_used_at
                        ? ` · Last used ${new Date(t.last_used_at).toLocaleString()}`
                        : " · Never used"}
                      {t.expires_at
                        ? ` · Expires ${new Date(t.expires_at).toLocaleDateString()}`
                        : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRevokeToken(t.id)}
                    aria-label={`Revoke token ${t.name}`}
                    className="pg-btn pg-btn--danger pg-btn--compact"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Revoke</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Section 3: Declarative CLI Sync & Prometheus Scraping */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="pg-panel space-y-3 p-6">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal
                className="h-4 w-4"
                style={{ color: "var(--p-accent)" }}
              />
              <h2 className="text-[16px] font-medium">
                Declarative CLI config sync
              </h2>
            </div>
            <button
              type="button"
              onClick={() => copyText("cli", cliSnippet)}
              className="pg-btn pg-btn--secondary pg-btn--compact"
            >
              {copiedKey === "cli" ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copiedKey === "cli" ? "Copied" : "Copy"}</span>
            </button>
          </div>
          <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
            Version-control your monitors in Git and reconcile drift with{" "}
            <code className="font-mono">pulsegrid diff</code> and{" "}
            <code className="font-mono">pulsegrid apply</code>.
          </p>
          <pre
            className="overflow-x-auto rounded-[4px] border p-3.5 font-mono text-[13px] leading-[1.55]"
            style={{
              borderColor: "var(--p-line)",
              backgroundColor: "var(--p-bg)",
              color: "var(--p-accent)",
            }}
          >
            {cliSnippet}
          </pre>
        </section>

        <section className="pg-panel space-y-3 p-6">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[16px] font-medium">
              Prometheus <code className="font-mono">/metrics</code> scrape
            </h2>
            <button
              type="button"
              onClick={() => copyText("prom", promSnippet)}
              className="pg-btn pg-btn--secondary pg-btn--compact"
            >
              {copiedKey === "prom" ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copiedKey === "prom" ? "Copied" : "Copy"}</span>
            </button>
          </div>
          <p className="text-[14px]" style={{ color: "var(--p-muted)" }}>
            Exposes monitor health, per-region latency, 24h uptime ratios, probe
            fleet health, and open incidents. Protect with{" "}
            <code className="font-mono">METRICS_TOKEN</code> in production.
          </p>
          <pre
            className="overflow-x-auto rounded-[4px] border p-3.5 font-mono text-[13px] leading-[1.55]"
            style={{
              borderColor: "var(--p-line)",
              backgroundColor: "var(--p-bg)",
              color: "var(--p-ink)",
            }}
          >
            {promSnippet}
          </pre>
        </section>
      </div>
    </div>
  );
}
