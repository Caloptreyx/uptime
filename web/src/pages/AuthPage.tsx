import { Eye, EyeOff, KeyRound, MailCheck, ShieldCheck } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowGlyph, BrandMark } from "../components/BrandMark";
import { StatusGlyph, type UiState, stateLabel } from "../components/StatusBadge";
import { type AuthProvidersResponse, api } from "../lib/api";
import { authClient } from "../lib/auth-client";
import "../styles/settings.css";

export function FormError({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <div id={id} role="alert" className="pg-notice" data-tone="down">
      <StatusGlyph state="down" size={9} />
      <span>{children}</span>
    </div>
  );
}

function FormNotice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="pg-notice" data-tone="up">
      <StatusGlyph state="up" size={9} />
      <span>{children}</span>
    </div>
  );
}

function Wordmark({ className }: { className: string }) {
  return (
    <div className={className}>
      <BrandMark size={26} />
      <span>Uptime</span>
    </div>
  );
}

/** Deterministic 24-tick strip for the decorative wall: mostly up, a few marked hours. */
function demoTicks(seed: number, marks: Array<[number, UiState]> = []) {
  return Array.from({ length: 24 }, (_, i) => {
    const mark = marks.find(([at]) => at === i);
    const wave = ((seed * 31 + i * 17) % 23) / 23;
    return { state: mark ? mark[1] : "up", height: 38 + Math.round(wave * 62) };
  });
}

const DEMO_TILES: Array<{
  name: string;
  kind: string;
  state: UiState;
  ms?: string;
  cause?: string;
  ticks: ReturnType<typeof demoTicks>;
  extra?: boolean;
}> = [
  {
    name: "Billing webhooks",
    kind: "HTTP",
    state: "down",
    ms: "4m",
    cause: "connection refused on port 443",
    ticks: demoTicks(1, [[20, "down"], [21, "down"], [22, "down"], [23, "down"]]),
  },
  { name: "Search indexer", kind: "HTTP", state: "degraded", ms: "612", ticks: demoTicks(2, [[9, "degraded"], [22, "degraded"], [23, "degraded"]]) },
  { name: "Website", kind: "HTTP", state: "up", ms: "142", ticks: demoTicks(3) },
  { name: "Public API", kind: "JSON", state: "up", ms: "96", ticks: demoTicks(4, [[5, "degraded"]]) },
  { name: "Edge DNS", kind: "DNS", state: "up", ms: "31", ticks: demoTicks(5), extra: true },
  { name: "Primary database", kind: "TCP", state: "maintenance", ms: "28", ticks: demoTicks(6, [[14, "maintenance"], [15, "maintenance"]]), extra: true },
  { name: "Survival (Java)", kind: "MC Java", state: "up", ms: "78", ticks: demoTicks(7), extra: true },
];

/** A still excerpt of the monitor wall, drawn with the app's own classes. Decorative only. */
function WallExcerpt() {
  return (
    <div className="pg-panel pg-auth__wall" aria-hidden="true" inert>
      <div className="pg-auth__wall-head">
        <span>Overview</span>
        <span className="pg-state" data-state="up">
          <StatusGlyph state="up" size={8} />
          Live
        </span>
      </div>
      <div className="pg-auth__kpis">
        <div className="pg-kpi">
          <span className="pg-kpi__label">Uptime, 24 hours</span>
          <span className="pg-kpi__value">
            99.62<span className="pg-unit">%</span>
          </span>
        </div>
        <div className="pg-kpi">
          <span className="pg-kpi__label">Monitors up</span>
          <span className="pg-kpi__value">
            14<span className="pg-unit">of 17</span>
          </span>
        </div>
        <div className="pg-kpi">
          <span className="pg-kpi__label">Average latency</span>
          <span className="pg-kpi__value">
            139<span className="pg-unit">ms</span>
          </span>
        </div>
      </div>
      <div className="pg-auth__tiles">
        {DEMO_TILES.map((t) => (
          <div key={t.name} className="pg-auth__tile" data-state={t.state} data-extra={t.extra ? "" : undefined}>
            <div className="pg-auth__tile-top">
              <span className="pg-state" data-state={t.state}>
                <StatusGlyph state={t.state} />
                {stateLabel(t.state)}
              </span>
              <span className="pg-auth__kind">{t.kind}</span>
            </div>
            <span className="pg-auth__tile-name">{t.name}</span>
            {t.cause && <span className="pg-auth__cause">{t.cause}</span>}
            <div className="pg-auth__tile-foot">
              <div className="pg-strip" style={{ height: 18 }}>
                {t.ticks.map((tick, i) => (
                  <span
                    key={i}
                    className="pg-strip__tick"
                    data-state={tick.state}
                    style={{ height: tick.state === "up" ? `${tick.height}%` : "100%" }}
                  />
                ))}
              </div>
              <span className="pg-auth__ms" style={t.state === "down" ? { color: "var(--st-down)" } : undefined}>
                {t.ms}
                {t.state !== "down" && <span className="pg-unit">ms</span>}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Shared frame for sign in, sign up and password reset: on desktop a product panel on the left
 * shows a slice of the monitor wall; the form card sits on the right. Phones get the form first.
 */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="pg-auth">
      <main className="pg-auth__main">
        <Wordmark className="pg-auth__brand" />
        <div className="pg-panel pg-auth__card pg-enter">{children}</div>
      </main>
      <aside className="pg-auth__product" aria-label="About Uptime">
        <Wordmark className="pg-auth__wordmark" />
        <div className="pg-auth__stage">
          <WallExcerpt />
          <p className="pg-auth__line">
            Self-hosted uptime monitoring: checks from your own probes, alerts when something
            breaks, and public status pages.
          </p>
        </div>
      </aside>
    </div>
  );
}

/** Eyebrow above an auth card title: an icon and a short label. */
export function AuthEyebrow({ icon: Icon, children }: { icon: typeof KeyRound; children: ReactNode }) {
  return (
    <div className="pg-auth__eyebrow">
      <Icon className="h-4 w-4" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

/**
 * Where the emailed verification link returns the browser. Better Auth signs the user in and
 * redirects here, appending `error=<code>` when the link is expired or invalid; this page then
 * finishes the sign-in or explains the error, and continues to `next`.
 */
function verificationCallbackURL(next: string): string {
  return `/login?verified=1&next=${encodeURIComponent(next)}`;
}

const VERIFY_LINK_ERRORS: Record<string, string> = {
  TOKEN_EXPIRED: "This verification link has expired. Sign in to get a new one.",
  INVALID_TOKEN: "This verification link is not valid. Sign in to get a new one.",
};

/** Where to land after signing in: the protected page that sent the user here, else Overview. */
function redirectTarget(state: unknown): string {
  if (state && typeof state === "object" && "from" in state) {
    const from = state.from;
    if (
      typeof from === "string" &&
      from.startsWith("/") &&
      !from.startsWith("//") &&
      !from.startsWith("/\\") &&
      !/^\/(login|register)(?:[/?#]|$)/.test(from)
    ) {
      return from;
    }
  }
  return "/";
}

export function AuthPage({
  mode,
  onSuccess,
}: {
  mode: "login" | "register";
  onSuccess: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const nextParam = searchParams.get("next");
  const verifiedLanding = searchParams.get("verified") === "1";
  const verifyLinkError = searchParams.get("error");
  const afterAuth = redirectTarget(location.state ?? (nextParam ? { from: nextParam } : null));
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [ssoPending, setSsoPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // OIDC / Social providers discovered from auth service
  const [providers, setProviders] = useState<AuthProvidersResponse["providers"]>(
    [],
  );
  const [passwordEnabled, setPasswordEnabled] = useState(true);
  const [passwordReset, setPasswordReset] = useState(false);
  const [inviteOnly, setInviteOnly] = useState(false);
  const [emailVerification, setEmailVerification] = useState(false);
  const [passwordSignup, setPasswordSignup] = useState(true);
  const [signupClosedReason, setSignupClosedReason] =
    useState<AuthProvidersResponse["passwordSignupClosedReason"]>(null);

  // Email verification step: after a sign-up that needs it, or a sign-in by an unverified account
  const [verification, setVerification] = useState<{
    email: string;
    reason: "signup" | "signin";
  } | null>(null);
  const [resend, setResend] = useState<"idle" | "sending" | "sent">("idle");

  // TOTP 2FA verification step
  const [needsTwoFactor, setNeedsTwoFactor] = useState(false);
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [trustDevice, setTrustDevice] = useState(true);

  useEffect(() => {
    // `inviteOnly`, `emailVerification` and `passwordSignup` come from the auth service;
    // older services omit them.
    api<AuthProvidersResponse>("/api/auth/providers")
      .then((res) => {
        setProviders(res.providers ?? []);
        setPasswordEnabled(res.passwordEnabled !== false);
        setPasswordReset(res.passwordReset === true);
        setInviteOnly(res.inviteOnly === true);
        setEmailVerification(res.emailVerification === true);
        setPasswordSignup(res.passwordSignup !== false);
        setSignupClosedReason(res.passwordSignupClosedReason ?? null);
      })
      .catch(() => {});
  }, []);

  // Clear a stale error when switching between sign in and register.
  useEffect(() => {
    setError(null);
  }, [mode]);

  // Back from a password reset: every session was signed out.
  const resetLanding = searchParams.get("reset") === "1";
  useEffect(() => {
    if (resetLanding) {
      setNotice("Your password was changed and every device was signed out. Sign in with the new password.");
    }
  }, [resetLanding]);

  // Back from an emailed verification link: Better Auth has already signed the user in.
  useEffect(() => {
    if (!verifiedLanding) return;
    if (verifyLinkError) {
      setError(
        VERIFY_LINK_ERRORS[verifyLinkError] ??
          "This verification link could not be used. Sign in to get a new one.",
      );
      return;
    }
    let cancelled = false;
    const signInPrompt = "Your email address is verified. Sign in to continue.";
    authClient
      .getSession()
      .then(async (res) => {
        if (cancelled) return;
        if (res.data?.session) {
          await onSuccess();
          navigate(afterAuth, { replace: true });
        } else {
          setNotice(signInPrompt);
        }
      })
      .catch(() => {
        if (!cancelled) setNotice(signInPrompt);
      });
    return () => {
      cancelled = true;
    };
  }, [verifiedLanding, verifyLinkError, afterAuth, navigate, onSuccess]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      if (mode === "register") {
        const res = await authClient.signUp.email({
          email,
          password,
          name: name.trim() || email.split("@")[0],
          callbackURL: verificationCallbackURL(afterAuth),
        });
        if (res.error) {
          setError(res.error.message || "Registration failed");
          return;
        }
        // With email verification on, sign-up returns no session until the link is opened.
        if (!res.data?.token) {
          setVerification({ email, reason: "signup" });
          setResend("idle");
          setPassword("");
          return;
        }
      } else {
        const res = await authClient.signIn.email({
          email,
          password,
        });
        if (res.error) {
          if (res.error.code === "EMAIL_NOT_VERIFIED") {
            setVerification({ email, reason: "signin" });
            setResend("idle");
            setPassword("");
            return;
          }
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
      navigate(afterAuth, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    if (!verification) return;
    setError(null);
    setResend("sending");
    try {
      const res = await authClient.sendVerificationEmail({
        email: verification.email,
        callbackURL: verificationCallbackURL(afterAuth),
      });
      if (res.error) {
        setResend("idle");
        setError(res.error.message || "Could not send a new verification link");
        return;
      }
      setResend("sent");
      // Allow another request after a short pause, in case the mail does not arrive.
      window.setTimeout(() => setResend("idle"), 30_000);
    } catch (err) {
      setResend("idle");
      setError(err instanceof Error ? err.message : "Could not send a new verification link");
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
      navigate(afterAuth, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setLoading(false);
    }
  };

  const handleSsoSignIn = async (providerId: string) => {
    setError(null);
    setSsoPending(providerId);
    try {
      const res = await authClient.signIn.social({
        provider: providerId,
        callbackURL: afterAuth,
      });
      if (res.error) {
        setError(res.error.message || `SSO sign-in failed (${providerId})`);
        setSsoPending(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "SSO redirect failed");
      setSsoPending(null);
    }
  };

  const isRegister = mode === "register";
  const errorId = "auth-error";
  // The register page hides the password form when the auth service has closed password sign-up.
  const showPasswordForm = passwordEnabled && (!isRegister || passwordSignup);

  return (
    <AuthLayout>
      {needsTwoFactor ? (
        <>
          <AuthEyebrow icon={ShieldCheck}>Two-factor verification</AuthEyebrow>
          <h1 className="pg-auth__title">
            {useBackupCode ? "Enter a backup code" : "Enter authenticator code"}
          </h1>
          <p className="pg-auth__lede">
            {useBackupCode
              ? "Use one of your saved single-use recovery codes to finish signing in."
              : "Open your authenticator app and enter the 6-digit code for Uptime."}
          </p>

          <form onSubmit={handleVerifyTwoFactor} className="mt-6 space-y-4" aria-busy={loading}>
            <div>
              <label htmlFor="auth-totp" className="pg-label">
                {useBackupCode ? "Recovery code" : "6-digit code"}
              </label>
              <input
                id="auth-totp"
                name="code"
                type="text"
                required
                autoFocus
                inputMode={useBackupCode ? "text" : "numeric"}
                autoComplete="one-time-code"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder={useBackupCode ? "abcde-12345" : "123456"}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                className="pg-input font-mono text-[16px] tracking-[0.14em]"
              />
            </div>

            <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-[13.5px]">
              <input
                type="checkbox"
                checked={trustDevice}
                onChange={(e) => setTrustDevice(e.target.checked)}
                className="pg-check"
              />
              <span className="pg-muted">Trust this device for 30 days</span>
            </label>

            {error && <FormError id={errorId}>{error}</FormError>}

            <button type="submit" disabled={loading} className="pg-btn pg-btn--primary w-full">
              <span>{loading ? "Verifying..." : "Verify and sign in"}</span>
              {!loading && <ArrowGlyph />}
            </button>
          </form>

          <div className="pg-auth__foot flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setUseBackupCode((v) => !v);
                setTotpCode("");
                setError(null);
              }}
              className="pg-link bg-transparent p-0"
            >
              {useBackupCode ? "Use authenticator code" : "Use a backup code"}
            </button>
            <button
              type="button"
              onClick={() => {
                setNeedsTwoFactor(false);
                setTotpCode("");
                setError(null);
              }}
              className="pg-muted bg-transparent p-0 hover:underline"
            >
              Back to sign in
            </button>
          </div>
        </>
      ) : verification ? (
        <>
          <AuthEyebrow icon={MailCheck}>Email verification</AuthEyebrow>
          <h1 className="pg-auth__title">
            {verification.reason === "signup" ? "Check your email" : "Verify your email address"}
          </h1>
          <p className="pg-auth__lede">
            {verification.reason === "signup" ? "We sent a verification link to " : "The address "}
            <strong className="font-medium" style={{ color: "var(--p-ink)" }}>
              {verification.email}
            </strong>
            {verification.reason === "signup"
              ? ". Open it to confirm the address and finish creating your account. The link expires in 1 hour."
              : " is not verified yet. Send a new verification link and open it to finish signing in."}
          </p>

          <div className="mt-6 space-y-4">
            {resend === "sent" && (
              <FormNotice>
                A new verification link is on its way. It can take a minute to arrive; check your
                spam folder too.
              </FormNotice>
            )}
            {error && <FormError id={errorId}>{error}</FormError>}
            <button
              type="button"
              onClick={handleResendVerification}
              disabled={resend !== "idle"}
              aria-busy={resend === "sending"}
              className={`pg-btn ${verification.reason === "signin" ? "pg-btn--primary" : "pg-btn--secondary"} w-full`}
            >
              {resend === "sending"
                ? "Sending..."
                : resend === "sent"
                  ? "Link sent"
                  : verification.reason === "signup"
                    ? "Resend link"
                    : "Send a new link"}
            </button>
          </div>

          <div className="pg-auth__foot">
            <button
              type="button"
              onClick={() => {
                setVerification(null);
                setResend("idle");
                setError(null);
                if (isRegister) navigate("/login", { state: location.state });
              }}
              className="pg-muted bg-transparent p-0 hover:underline"
            >
              Back to sign in
            </button>
          </div>
        </>
      ) : (
        <>
          <h1 className="pg-auth__title">{isRegister ? "Create your account" : "Sign in to Uptime"}</h1>
          <p className="pg-auth__lede">
            {isRegister
              ? `${
                  inviteOnly
                    ? "This instance is invitation-only. Register with the email address your invitation was sent to, then open the invitation link."
                    : "On a new instance the first account becomes the server admin and owns the default workspace. Later accounts join a workspace by invitation or create their own."
                }${
                  emailVerification && passwordSignup
                    ? " We email you a link to confirm the address before you can sign in."
                    : ""
                }`
              : "Use your workspace account to reach monitors, probes and incidents."}
          </p>

          {notice && (
            <div className="mt-4">
              <FormNotice>{notice}</FormNotice>
            </div>
          )}

          {/* OIDC / SSO / social sign-in when configured */}
          {providers.length > 0 && (
            <div className="mt-6 space-y-2">
              {providers.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSsoSignIn(p.id)}
                  disabled={ssoPending !== null}
                  aria-busy={ssoPending === p.id}
                  className="pg-btn pg-btn--secondary w-full"
                >
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {ssoPending === p.id ? `Redirecting to ${p.name}...` : `Continue with ${p.name}`}
                  </span>
                </button>
              ))}
              {showPasswordForm && <div className="pg-auth__divider">or use your email</div>}
            </div>
          )}

          {showPasswordForm && (
            <form
              onSubmit={handleSubmit}
              className={`${providers.length > 0 ? "mt-4" : "mt-6"} space-y-4`}
              aria-busy={loading}
            >
              {isRegister && (
                <div>
                  <label htmlFor="auth-name" className="pg-label">
                    Full name
                  </label>
                  <input
                    id="auth-name"
                    name="name"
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
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  inputMode="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="ops@company.example"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  className="pg-input"
                />
              </div>

              <div>
                <div className="flex items-baseline justify-between gap-3">
                  <label htmlFor="auth-password" className="pg-label">
                    Password
                  </label>
                  {!isRegister && passwordReset && (
                    <Link to="/forgot-password" state={{ email: email.trim() }} className="pg-link text-[12.5px]">
                      Forgot password?
                    </Link>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={8}
                    autoComplete={isRegister ? "new-password" : "current-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={
                      [isRegister ? "auth-password-hint" : null, error ? errorId : null]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    className="pg-input pr-12"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-pressed={showPassword}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="pg-icon-btn absolute right-1 top-1/2 -translate-y-1/2"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {isRegister && (
                  <p id="auth-password-hint" className="pg-hint">
                    At least 8 characters.
                  </p>
                )}
              </div>

              {error && <FormError id={errorId}>{error}</FormError>}

              <button type="submit" disabled={loading} className="pg-btn pg-btn--primary w-full">
                <span>
                  {loading
                    ? isRegister
                      ? "Creating account..."
                      : "Signing in..."
                    : isRegister
                      ? "Create account"
                      : "Sign in"}
                </span>
                {!loading && <ArrowGlyph />}
              </button>
            </form>
          )}

          {!passwordEnabled && providers.length === 0 && (
            <p className="pg-auth__lede mt-6">
              No sign-in method is configured on this instance. Ask your administrator to enable
              password sign-in or a single sign-on provider.
            </p>
          )}

          {isRegister && passwordEnabled && !passwordSignup && (
            <div className={providers.length > 0 ? "mt-4" : "mt-6"}>
              <div className="pg-notice" data-tone="warn" role="status">
                <StatusGlyph state="degraded" size={9} />
                <span>
                  {signupClosedReason === "invite_only_without_email_verification"
                    ? `Password sign-up is closed: this instance cannot send email, so it cannot confirm that an invited address is yours. ${
                        providers.length > 0
                          ? "Continue with single sign-on using the invited address, or ask an administrator to configure SMTP."
                          : "Ask an administrator to configure SMTP or a single sign-on provider."
                      }`
                    : "Password sign-up is closed on this instance."}
                </span>
              </div>
            </div>
          )}

          {!showPasswordForm && error && (
            <div className="mt-4">
              <FormError id={errorId}>{error}</FormError>
            </div>
          )}

          {passwordEnabled && (
            <p className="pg-auth__foot text-center">
              {isRegister ? "Already have an account?" : "Need a workspace account?"}{" "}
              <button
                type="button"
                onClick={() => navigate(isRegister ? "/login" : "/register", { state: location.state })}
                className="pg-link bg-transparent p-0"
              >
                {isRegister ? "Sign in" : "Create account"}
              </button>
            </p>
          )}
        </>
      )}
    </AuthLayout>
  );
}
