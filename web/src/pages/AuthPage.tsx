import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { StatusText } from "../components/StatusBadge";
import { type AuthProvidersResponse, api } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { AuthLayout, FormMessage, PasswordInput } from "./auth/AuthLayout";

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
  const errorMessage = error && (
    <FormMessage id={errorId} failed>
      {error}
    </FormMessage>
  );

  if (needsTwoFactor) {
    return (
      <AuthLayout
        title="Two-factor"
        lede={
          useBackupCode
            ? "Use one of the backup codes you saved. Each works once."
            : "Open your authenticator app and type the 6 digits it shows for Uptime."
        }
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setUseBackupCode((v) => !v);
                setTotpCode("");
                setError(null);
              }}
              className="pg-link"
            >
              {useBackupCode ? "Use the authenticator app" : "Use a backup code"}
            </button>
            <button
              type="button"
              onClick={() => {
                setNeedsTwoFactor(false);
                setTotpCode("");
                setError(null);
              }}
              className="pg-link"
            >
              Back to sign in
            </button>
          </>
        }
      >
        <form onSubmit={handleVerifyTwoFactor} className="space-y-5" aria-busy={loading}>
          <div>
            <label htmlFor="auth-totp" className="pg-label">
              {useBackupCode ? "Backup code" : "6-digit code"}
            </label>
            <input
              id="auth-totp"
              name="code"
              type="text"
              required
              // biome-ignore lint/a11y/noAutofocus: the only field of this step
              autoFocus
              inputMode={useBackupCode ? "text" : "numeric"}
              autoComplete="one-time-code"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              placeholder={useBackupCode ? "abcde-12345" : "123456"}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className="pg-input font-mono"
            />
          </div>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              checked={trustDevice}
              onChange={(e) => setTrustDevice(e.target.checked)}
              className="pg-check"
            />
            Trust this device for 30 days
          </label>
          {errorMessage}
          <button type="submit" disabled={loading} className="pg-btn pg-btn--primary w-full">
            {loading ? "Checking" : "Sign in"}
          </button>
        </form>
      </AuthLayout>
    );
  }

  if (verification) {
    const signup = verification.reason === "signup";
    return (
      <AuthLayout
        title={signup ? "Check your email" : "Confirm your email"}
        lede={
          signup
            ? "Open the link we sent to finish creating your account. It works for 1 hour."
            : "This address is not confirmed yet. Send a new link and open it to finish signing in."
        }
        footer={
          <button
            type="button"
            onClick={() => {
              setVerification(null);
              setResend("idle");
              setError(null);
              if (isRegister) navigate("/login", { state: location.state });
            }}
            className="pg-link"
          >
            Back to sign in
          </button>
        }
      >
        <div className="space-y-5">
          <div>
            <p className="pg-muted">{signup ? "Sent to" : "Your address"}</p>
            <p className="text-[21px] font-semibold [overflow-wrap:anywhere]">{verification.email}</p>
          </div>
          {resend === "sent" && (
            <FormMessage>A new link is on its way. It can take a minute; look in your spam folder too.</FormMessage>
          )}
          {errorMessage}
          <button
            type="button"
            onClick={handleResendVerification}
            disabled={resend !== "idle"}
            aria-busy={resend === "sending"}
            className={`pg-btn ${signup ? "pg-btn--secondary" : "pg-btn--primary"} w-full`}
          >
            {resend === "sending" ? "Sending" : resend === "sent" ? "Link sent" : "Send a new link"}
          </button>
        </div>
      </AuthLayout>
    );
  }

  const registerLede = `${
    inviteOnly
      ? "This server is by invitation only. Register with the address you were invited at, then open the invitation link."
      : "The first account on a new server runs it. Everyone after that joins an organization by invitation or starts one."
  }${emailVerification && passwordSignup ? " We email you a link to confirm your address." : ""}`;

  return (
    <AuthLayout
      title={isRegister ? "Create account" : "Sign in"}
      lede={isRegister ? registerLede : "Monitors, incidents and status pages of your organization."}
      footer={
        passwordEnabled && (
          <span>
            {isRegister ? "Already have an account?" : "No account yet?"}{" "}
            <button
              type="button"
              onClick={() => navigate(isRegister ? "/login" : "/register", { state: location.state })}
              className="pg-link"
            >
              {isRegister ? "Sign in" : "Create one"}
            </button>
          </span>
        )
      }
    >
      <div className="space-y-5">
        {notice && <FormMessage>{notice}</FormMessage>}

        {providers.length > 0 && (
          <div className="space-y-2">
            {providers.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSsoSignIn(p.id)}
                disabled={ssoPending !== null}
                aria-busy={ssoPending === p.id}
                className="pg-btn pg-btn--secondary w-full"
              >
                <KeyRound aria-hidden="true" />
                {ssoPending === p.id ? `Going to ${p.name}` : `Continue with ${p.name}`}
              </button>
            ))}
            {showPasswordForm && <p className="au__or">or with your email</p>}
          </div>
        )}

        {showPasswordForm && (
          <form onSubmit={handleSubmit} className="space-y-5" aria-busy={loading}>
            {isRegister && (
              <div>
                <label htmlFor="auth-name" className="pg-label">
                  Name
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
            <PasswordInput
              id="auth-password"
              name="password"
              label="Password"
              aside={
                !isRegister &&
                passwordReset && (
                  <Link to="/forgot-password" state={{ email: email.trim() }} className="pg-link">
                    Forgot password?
                  </Link>
                )
              }
              hint={isRegister ? "At least 8 characters." : undefined}
              autoComplete={isRegister ? "new-password" : "current-password"}
              value={password}
              onChange={setPassword}
              errorId={error ? errorId : undefined}
            />
            {errorMessage}
            <button type="submit" disabled={loading} className="pg-btn pg-btn--primary w-full">
              {isRegister ? (loading ? "Creating account" : "Create account") : loading ? "Signing in" : "Sign in"}
            </button>
          </form>
        )}

        {!passwordEnabled && providers.length === 0 && (
          <p>No way to sign in is set up on this server. Ask its administrator to turn on passwords or single sign-on.</p>
        )}

        {isRegister && passwordEnabled && !passwordSignup && (
          <p role="status">
            <StatusText
              state="paused"
              label={
                signupClosedReason === "invite_only_without_email_verification"
                  ? `Password sign-up is closed: this server cannot send email, so it cannot confirm that an invited address is yours. ${
                      providers.length > 0
                        ? "Continue with single sign-on using the invited address, or ask an administrator to set up SMTP."
                        : "Ask an administrator to set up SMTP or single sign-on."
                    }`
                  : "Password sign-up is closed on this server."
              }
              className="!whitespace-normal"
            />
          </p>
        )}
        {!showPasswordForm && errorMessage}
      </div>
    </AuthLayout>
  );
}
