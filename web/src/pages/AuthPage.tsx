import { Eye, EyeOff, KeyRound, MailCheck, ShieldCheck } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowGlyph, BrandMark } from "../components/BrandMark";
import { type AuthProvidersResponse, api } from "../lib/api";
import { authClient } from "../lib/auth-client";

const CAPABILITIES = [
  {
    code: "17 monitor types",
    detail:
      "HTTP(S), keyword and JSON checks, multi-step synthetic, TCP/UDP, ICMP, gRPC, DNS, TLS and domain expiry, heartbeats, status feeds and 4 game server engines.",
  },
  {
    code: "WebSocket sync",
    detail:
      "Distributed Rust probes receive assignments in under a second and spool results to disk through outages.",
  },
  {
    code: "Region quorum",
    detail:
      "Multi-region confirmation, scheduled maintenance suppression and Prometheus metrics built in.",
  },
];

export function FormError({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <div
      id={id}
      role="alert"
      className="rounded-[4px] border px-3.5 py-2.5 text-[14px] leading-[1.5]"
      style={{
        borderColor: "var(--st-down-line)",
        backgroundColor: "var(--st-down-bg)",
        color: "var(--st-down)",
      }}
    >
      {children}
    </div>
  );
}

function FormNotice({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-[4px] border px-3.5 py-2.5 text-[14px] leading-[1.5]"
      style={{
        borderColor: "var(--st-up-line)",
        backgroundColor: "var(--st-up-bg)",
        color: "var(--st-up)",
      }}
    >
      {children}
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
    <div
      className="flex min-h-[100dvh] flex-col lg:grid lg:grid-cols-[1.1fr_1fr]"
      style={{ backgroundColor: "var(--p-bg)", color: "var(--p-ink)" }}
    >
      {/* Authentication surface: first on mobile, right column on desktop */}
      <main className="order-1 flex flex-1 flex-col px-5 pb-10 pt-6 sm:px-10 lg:order-2 lg:items-center lg:justify-center lg:px-14 lg:py-12">
        <div className="mb-8 flex items-center gap-3 lg:hidden">
          <BrandMark size={28} />
          <span className="text-[18px] font-medium tracking-[-0.02em]">Uptime</span>
        </div>

        <div className="pg-panel mx-auto w-full max-w-[440px] p-6 sm:p-8 lg:mx-0">
          {needsTwoFactor ? (
            <>
              <div
                className="mb-3 inline-flex items-center gap-2 text-[13px] font-medium"
                style={{ color: "var(--p-accent)" }}
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>Two-factor verification</span>
              </div>
              <h1 className="text-[24px] leading-[1.15] tracking-[-0.03em]">
                {useBackupCode ? "Enter a backup code" : "Enter authenticator code"}
              </h1>
              <p
                className="mt-2 text-[14px] leading-[1.55]"
                style={{ color: "var(--p-muted)" }}
              >
                {useBackupCode
                  ? "Use one of your saved single-use recovery codes to finish signing in."
                  : "Open your authenticator app and enter the 6-digit code for Uptime."}
              </p>

              <form
                onSubmit={handleVerifyTwoFactor}
                className="mt-6 space-y-4"
                aria-busy={loading}
              >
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

                <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    checked={trustDevice}
                    onChange={(e) => setTrustDevice(e.target.checked)}
                    className="h-4 w-4 accent-[var(--p-action)]"
                  />
                  <span style={{ color: "var(--p-muted)" }}>
                    Trust this device for 30 days
                  </span>
                </label>

                {error && <FormError id={errorId}>{error}</FormError>}

                <button
                  type="submit"
                  disabled={loading}
                  className="pg-btn pg-btn--primary w-full"
                >
                  <span>{loading ? "Verifying..." : "Verify and sign in"}</span>
                  {!loading && <ArrowGlyph />}
                </button>
              </form>

              <div
                className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-[14px]"
                style={{ borderColor: "var(--p-line)" }}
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
                  {useBackupCode ? "Use authenticator code" : "Use a backup code"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNeedsTwoFactor(false);
                    setTotpCode("");
                    setError(null);
                  }}
                  className="bg-transparent p-0 text-[14px] hover:underline"
                  style={{ color: "var(--p-muted)" }}
                >
                  Back to sign in
                </button>
              </div>
            </>
          ) : verification ? (
            <>
              <div
                className="mb-3 inline-flex items-center gap-2 text-[13px] font-medium"
                style={{ color: "var(--p-accent)" }}
              >
                <MailCheck className="h-4 w-4" aria-hidden="true" />
                <span>Email verification</span>
              </div>
              <h1 className="text-[24px] leading-[1.15] tracking-[-0.03em]">
                {verification.reason === "signup" ? "Check your email" : "Verify your email address"}
              </h1>
              <p
                className="mt-2 text-[14px] leading-[1.55]"
                style={{ color: "var(--p-muted)" }}
              >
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
                    A new verification link is on its way. It can take a minute to arrive; check
                    your spam folder too.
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

              <div
                className="mt-6 border-t pt-4 text-[14px]"
                style={{ borderColor: "var(--p-line)" }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setVerification(null);
                    setResend("idle");
                    setError(null);
                    if (isRegister) navigate("/login", { state: location.state });
                  }}
                  className="bg-transparent p-0 text-[14px] hover:underline"
                  style={{ color: "var(--p-muted)" }}
                >
                  Back to sign in
                </button>
              </div>
            </>
          ) : (
            <>
              <h1 className="text-[24px] leading-[1.15] tracking-[-0.03em]">
                {isRegister ? "Create your account" : "Sign in to Uptime"}
              </h1>
              <p
                className="mt-2 text-[14px] leading-[1.55]"
                style={{ color: "var(--p-muted)" }}
              >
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
                  : "Use your workspace credentials to reach monitors, probes and incidents."}
              </p>

              {notice && (
                <div className="mt-4">
                  <FormNotice>{notice}</FormNotice>
                </div>
              )}

              {/* OIDC / SSO / social sign-in when configured */}
              {providers.length > 0 && (
                <div className="mt-6 space-y-2.5">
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
                        {ssoPending === p.id
                          ? `Redirecting to ${p.name}...`
                          : `Continue with ${p.name}`}
                      </span>
                    </button>
                  ))}
                  {showPasswordForm && (
                    <div
                      className="flex items-center gap-3 pt-2 text-[13px]"
                      style={{ color: "var(--p-muted)" }}
                    >
                      <span
                        className="h-px flex-1"
                        style={{ backgroundColor: "var(--p-line)" }}
                        aria-hidden="true"
                      />
                      <span>or</span>
                      <span
                        className="h-px flex-1"
                        style={{ backgroundColor: "var(--p-line)" }}
                        aria-hidden="true"
                      />
                    </div>
                  )}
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
                        <Link
                          to="/forgot-password"
                          state={{ email: email.trim() }}
                          className="pg-link text-[13px]"
                        >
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
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                    {isRegister && (
                      <p
                        id="auth-password-hint"
                        className="mt-1.5 text-[13px]"
                        style={{ color: "var(--p-muted)" }}
                      >
                        At least 8 characters.
                      </p>
                    )}
                  </div>

                  {error && <FormError id={errorId}>{error}</FormError>}

                  <button
                    type="submit"
                    disabled={loading}
                    className="pg-btn pg-btn--primary w-full"
                  >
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
                <p className="mt-6 text-[14px] leading-[1.55]" style={{ color: "var(--p-muted)" }}>
                  No sign-in method is configured on this instance. Ask your administrator to
                  enable password sign-in or a single sign-on provider.
                </p>
              )}

              {isRegister && passwordEnabled && !passwordSignup && (
                <p
                  className={`${providers.length > 0 ? "mt-4" : "mt-6"} text-[14px] leading-[1.55]`}
                  style={{ color: "var(--p-muted)" }}
                >
                  {signupClosedReason === "invite_only_without_email_verification"
                    ? `Password sign-up is closed: this instance cannot send email, so it cannot confirm that an invited address is yours. ${
                        providers.length > 0
                          ? "Continue with single sign-on using the invited address, or ask an administrator to configure SMTP."
                          : "Ask an administrator to configure SMTP or a single sign-on provider."
                      }`
                    : "Password sign-up is closed on this instance."}
                </p>
              )}

              {!showPasswordForm && error && (
                <div className="mt-4">
                  <FormError id={errorId}>{error}</FormError>
                </div>
              )}

              {passwordEnabled && (
                <p
                  className="mt-6 border-t pt-5 text-center text-[14px]"
                  style={{
                    borderColor: "var(--p-line)",
                    color: "var(--p-muted)",
                  }}
                >
                  {isRegister ? "Already have an account?" : "Need a workspace account?"}{" "}
                  <button
                    type="button"
                    onClick={() =>
                      navigate(isRegister ? "/login" : "/register", { state: location.state })
                    }
                    className="pg-link bg-transparent p-0"
                  >
                    {isRegister ? "Sign in" : "Create account"}
                  </button>
                </p>
              )}
            </>
          )}
        </div>
      </main>

      {/* Product summary: below the form on mobile, left column on desktop */}
      <section
        aria-label="About Uptime"
        className="order-2 border-t px-5 py-10 sm:px-10 lg:order-1 lg:flex lg:flex-col lg:border-r lg:border-t-0 lg:px-14 lg:py-12"
        style={{
          borderColor: "var(--p-line)",
          backgroundColor: "color-mix(in srgb, var(--p-surface) 40%, var(--p-bg))",
        }}
      >
        <div className="hidden items-center gap-3 lg:flex">
          <BrandMark size={28} />
          <span className="text-[18px] font-medium tracking-[-0.02em]">Uptime</span>
        </div>

        <div className="max-w-[520px] lg:my-auto">
          <h2 className="text-[24px] leading-[1.12] tracking-[-0.035em] sm:text-[36px]">
            Distributed uptime monitoring for ops teams.
          </h2>
          <p
            className="mt-4 max-w-[46ch] text-[15px] leading-[1.6] sm:text-[16px]"
            style={{ color: "var(--p-muted)" }}
          >
            Self-hosted Rust probes, long-term latency history and public status
            pages in one workspace.
          </p>

          <dl
            className="mt-8 divide-y border-y"
            style={{ borderColor: "var(--p-line)" }}
          >
            {CAPABILITIES.map((cap) => (
              <div
                key={cap.code}
                className="grid grid-cols-1 gap-1 py-4 sm:grid-cols-[148px_1fr] sm:gap-4"
                style={{ borderColor: "var(--p-line)" }}
              >
                <dt
                  className="text-[14px] font-medium"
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
      </section>
    </div>
  );
}
