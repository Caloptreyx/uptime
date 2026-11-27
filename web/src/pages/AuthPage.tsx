import { KeyRound, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowGlyph, BrandMark } from "../components/BrandMark";
import { type AuthProvidersResponse, api } from "../lib/api";
import { authClient } from "../lib/auth-client";

const CAPABILITIES = [
  {
    code: "16 protocols",
    detail:
      "HTTP(S), multi-step synthetic, TCP/UDP, ICMP, gRPC, DNS, TLS, RDAP, heartbeats, and 4 game server engines.",
  },
  {
    code: "WebSocket sync",
    detail:
      "Distributed Rust probes receive assignments in under a second and spool results to disk through outages.",
  },
  {
    code: "Region quorum",
    detail:
      "Multi-region confirmation, scheduled maintenance suppression, and Prometheus metrics built in.",
  },
];

export function AuthPage({
  mode,
  onSuccess,
}: {
  mode: "login" | "register";
  onSuccess: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // OIDC / Social providers discovered from auth service
  const [providers, setProviders] = useState<AuthProvidersResponse["providers"]>(
    [],
  );
  const [passwordEnabled, setPasswordEnabled] = useState(true);

  // TOTP 2FA verification step
  const [needsTwoFactor, setNeedsTwoFactor] = useState(false);
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(true);

  useEffect(() => {
    api<AuthProvidersResponse>("/api/auth/providers")
      .then((res) => {
        setProviders(res.providers ?? []);
        setPasswordEnabled(res.passwordEnabled !== false);
      })
      .catch(() => {});
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === "register") {
        const res = await authClient.signUp.email({
          email,
          password,
          name: name.trim() || email.split("@")[0],
        });
        if (res.error) {
          setError(res.error.message || "Registration failed");
          return;
        }
      } else {
        const res = await authClient.signIn.email({
          email,
          password,
        });
        if (res.error) {
          setError(res.error.message || "Invalid email or password");
          return;
        }
        const data = res.data as { twoFactorRedirect?: boolean } | null;
        if (data?.twoFactorRedirect) {
          setNeedsTwoFactor(true);
          return;
        }
      }
      await onSuccess();
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyTwoFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const cleaned = totpCode.trim();
      const res = useBackupCode
        ? await authClient.twoFactor.verifyBackupCode({
            code: cleaned,
            trustDevice,
          })
        : await authClient.twoFactor.verifyTotp({
            code: cleaned,
            trustDevice,
          });
      if (res.error) {
        setError(res.error.message || "Invalid verification code");
        return;
      }
      await onSuccess();
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setLoading(false);
    }
  };

  const handleSsoSignIn = async (providerId: string) => {
    setError(null);
    try {
      const res = await authClient.signIn.social({
        provider: providerId,
        callbackURL: "/",
      });
      if (res.error) {
        setError(res.error.message || `SSO sign-in failed (${providerId})`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "SSO redirect failed");
    }
  };

  return (
    <div
      className="min-h-screen lg:grid lg:grid-cols-[1.15fr_1fr]"
      style={{ backgroundColor: "var(--p-bg)", color: "var(--p-ink)" }}
    >
      {/* Left editorial & telemetry column */}
      <section
        className="flex flex-col justify-between border-b px-6 py-8 sm:px-10 lg:border-b-0 lg:border-r lg:px-14 lg:py-12"
        style={{ borderColor: "var(--p-line)" }}
      >
        <div className="flex items-center gap-3">
          <BrandMark size={28} />
          <span className="text-[18px] font-medium tracking-[-0.02em]">
            PulseGrid
          </span>
        </div>

        <div className="pg-enter my-10 max-w-[540px] lg:my-0">
          <h1 className="text-[32px] leading-[1.08] tracking-[-0.04em] sm:text-[42px]">
            Distributed uptime monitoring for ops teams.
          </h1>
          <p
            className="mt-4 max-w-[46ch] text-[16px] leading-[1.6]"
            style={{ color: "var(--p-muted)" }}
          >
            Self-hosted Rust probes, TimescaleDB latency history, and public
            status pages in one workspace.
          </p>

          <dl
            className="mt-9 divide-y border-t border-b"
            style={{ borderColor: "var(--p-line)" }}
          >
            {CAPABILITIES.map((cap) => (
              <div
                key={cap.code}
                className="grid grid-cols-1 gap-1.5 py-4 sm:grid-cols-[140px_1fr] sm:gap-4"
                style={{ borderColor: "var(--p-line)" }}
              >
                <dt
                  className="font-mono text-[13px] font-medium"
                  style={{ color: "var(--p-accent)" }}
                >
                  {cap.code}
                </dt>
                <dd
                  className="m-0 text-[14px] leading-[1.55]"
                  style={{ color: "var(--p-muted)" }}
                >
                  {cap.detail}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <div
          className="hidden font-mono text-[13px] lg:block"
          style={{ color: "var(--p-muted)" }}
        >
          PostgreSQL + TimescaleDB · Better Auth RBAC + OIDC/2FA · Axum WebSocket
          Hub
        </div>
      </section>

      {/* Right authentication surface */}
      <main className="flex items-center justify-center px-6 py-10 sm:px-10 lg:px-14">
        <div className="pg-panel w-full max-w-[420px] p-7 sm:p-8">
          {needsTwoFactor ? (
            <>
              <div
                className="mb-3 inline-flex items-center gap-2 font-mono text-[13px]"
                style={{ color: "var(--p-accent)" }}
              >
                <ShieldCheck className="h-4 w-4" />
                <span>Two-factor verification</span>
              </div>
              <h2 className="text-[24px] leading-[1.15] tracking-[-0.03em]">
                {useBackupCode
                  ? "Enter a backup code"
                  : "Enter authenticator code"}
              </h2>
              <p
                className="mt-2 text-[14px] leading-[1.55]"
                style={{ color: "var(--p-muted)" }}
              >
                {useBackupCode
                  ? "Use one of your saved single-use recovery codes to complete sign-in."
                  : "Open your TOTP authenticator app and enter the 6-digit code for PulseGrid."}
              </p>

              <form onSubmit={handleVerifyTwoFactor} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="auth-totp" className="pg-label">
                    {useBackupCode ? "Recovery code" : "6-digit code"}
                  </label>
                  <input
                    id="auth-totp"
                    type="text"
                    required
                    autoFocus
                    inputMode={useBackupCode ? "text" : "numeric"}
                    autoComplete="one-time-code"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder={useBackupCode ? "xxxx-xxxx" : "123456"}
                    className="pg-input font-mono text-[16px] tracking-[0.14em]"
                  />
                </div>

                <label className="flex items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    checked={trustDevice}
                    onChange={(e) => setTrustDevice(e.target.checked)}
                    className="h-4 w-4 accent-[#c6f19d]"
                  />
                  <span style={{ color: "var(--p-muted)" }}>
                    Trust this device for 30 days
                  </span>
                </label>

                {error && (
                  <div
                    role="alert"
                    className="rounded-[4px] border px-3.5 py-2.5 text-[14px]"
                    style={{
                      borderColor: "var(--st-down-line)",
                      backgroundColor: "var(--st-down-bg)",
                      color: "var(--st-down)",
                    }}
                  >
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="pg-btn pg-btn--primary w-full"
                >
                  <span>{loading ? "Verifying..." : "Verify & sign in"}</span>
                  {!loading && <ArrowGlyph />}
                </button>
              </form>

              <div
                className="mt-5 flex items-center justify-between border-t pt-4 text-[13px]"
                style={{
                  borderColor: "var(--p-line)",
                  color: "var(--p-muted)",
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setUseBackupCode((v) => !v);
                    setTotpCode("");
                    setError(null);
                  }}
                  className="pg-link bg-transparent p-0"
                >
                  {useBackupCode ? "Use 6-digit TOTP" : "Use a backup code"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNeedsTwoFactor(false);
                    setTotpCode("");
                    setError(null);
                  }}
                  className="bg-transparent p-0 hover:underline"
                  style={{ color: "var(--p-muted)" }}
                >
                  Back to sign in
                </button>
              </div>
            </>
          ) : (
            <>
              <h2 className="text-[24px] leading-[1.15] tracking-[-0.03em]">
                {mode === "register"
                  ? "Create an account"
                  : "Sign in to PulseGrid"}
              </h2>
              <p
                className="mt-2 text-[14px] leading-[1.55]"
                style={{ color: "var(--p-muted)" }}
              >
                {mode === "register"
                  ? "The first registered user becomes the instance Server Admin and Default Workspace Owner."
                  : "Enter your workspace credentials to access monitors, probes, and incidents."}
              </p>

              {/* OIDC / SSO / Social Sign-In Buttons when configured */}
              {providers.length > 0 && (
                <div className="mt-6 space-y-2.5">
                  {providers.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleSsoSignIn(p.id)}
                      className="pg-btn pg-btn--secondary w-full justify-center"
                    >
                      <KeyRound className="h-4 w-4" />
                      <span>Continue with {p.name}</span>
                    </button>
                  ))}
                  {passwordEnabled && (
                    <div className="relative py-2">
                      <div
                        className="border-t"
                        style={{ borderColor: "var(--p-line)" }}
                      />
                      <span
                        className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-3 font-mono text-[12px]"
                        style={{
                          backgroundColor: "var(--p-surface)",
                          color: "var(--p-muted)",
                        }}
                      >
                        or with email
                      </span>
                    </div>
                  )}
                </div>
              )}

              {passwordEnabled && (
                <form onSubmit={handleSubmit} className="mt-5 space-y-4">
                  {mode === "register" && (
                    <div>
                      <label htmlFor="auth-name" className="pg-label">
                        Full name
                      </label>
                      <input
                        id="auth-name"
                        type="text"
                        required
                        autoComplete="name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Jordan Patel"
                        className="pg-input"
                      />
                    </div>
                  )}

                  <div>
                    <label htmlFor="auth-email" className="pg-label">
                      Email address
                    </label>
                    <input
                      id="auth-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="ops@company.example"
                      className="pg-input"
                    />
                  </div>

                  <div>
                    <label htmlFor="auth-password" className="pg-label">
                      Password
                    </label>
                    <input
                      id="auth-password"
                      type="password"
                      required
                      minLength={8}
                      autoComplete={
                        mode === "register"
                          ? "new-password"
                          : "current-password"
                      }
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="pg-input"
                    />
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="rounded-[4px] border px-3.5 py-2.5 text-[14px]"
                      style={{
                        borderColor: "var(--st-down-line)",
                        backgroundColor: "var(--st-down-bg)",
                        color: "var(--st-down)",
                      }}
                    >
                      {error}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="pg-btn pg-btn--primary w-full"
                  >
                    <span>
                      {loading
                        ? "Working..."
                        : mode === "register"
                          ? "Create account"
                          : "Sign in"}
                    </span>
                    {!loading && <ArrowGlyph />}
                  </button>
                </form>
              )}

              {!passwordEnabled && error && (
                <div
                  role="alert"
                  className="mt-4 rounded-[4px] border px-3.5 py-2.5 text-[14px]"
                  style={{
                    borderColor: "var(--st-down-line)",
                    backgroundColor: "var(--st-down-bg)",
                    color: "var(--st-down)",
                  }}
                >
                  {error}
                </div>
              )}

              {passwordEnabled && (
                <div
                  className="mt-6 border-t pt-5 text-center text-[14px]"
                  style={{
                    borderColor: "var(--p-line)",
                    color: "var(--p-muted)",
                  }}
                >
                  {mode === "register" ? (
                    <>
                      Already have an account?{" "}
                      <button
                        type="button"
                        onClick={() => navigate("/login")}
                        className="pg-link bg-transparent p-0"
                      >
                        Sign in
                      </button>
                    </>
                  ) : (
                    <>
                      Need a workspace account?{" "}
                      <button
                        type="button"
                        onClick={() => navigate("/register")}
                        className="pg-link bg-transparent p-0"
                      >
                        Create account
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
