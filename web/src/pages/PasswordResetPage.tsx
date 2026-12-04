import { Eye, EyeOff, KeyRound } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowGlyph } from "../components/BrandMark";
import { type AuthProvidersResponse, api } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { AuthEyebrow, AuthLayout, FormError } from "./AuthPage";

/** Where the emailed link sends the browser; Better Auth appends `token` or `error`. */
const RESET_PAGE = "/reset-password";

/** Matches the auth service's link lifetime (`RESET_TOKEN_TTL_SECONDS`). */
const LINK_MINUTES = 30;

/**
 * Password reset by email: `forgot` asks for the address and mails a link; `reset` is where the
 * link lands and sets the new password. The request page always shows the same confirmation, so
 * it never tells whether an address has an account.
 */
export function PasswordResetPage({ mode }: { mode: "forgot" | "reset" }) {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const token = params.get("token");
  const linkError = params.get("error");
  const initialEmail =
    location.state && typeof location.state === "object" && "email" in location.state
      ? String(location.state.email ?? "")
      : "";

  const [available, setAvailable] = useState<boolean | null>(null);
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkInvalid, setLinkInvalid] = useState(mode === "reset" && (!token || !!linkError));

  useEffect(() => {
    api<AuthProvidersResponse>("/api/auth/providers")
      .then((res) => setAvailable(res.passwordReset === true))
      .catch(() => setAvailable(false));
  }, []);

  const handleRequest = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await authClient.requestPasswordReset({
        email: email.trim(),
        redirectTo: RESET_PAGE,
      });
      if (res.error) {
        setError(
          res.error.status === 429
            ? "Too many reset requests. Wait a while and try again."
            : res.error.message || "The reset link could not be requested.",
        );
      } else {
        setSentTo(email.trim());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The reset link could not be requested.");
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await authClient.resetPassword({ newPassword: password, token });
      if (res.error) {
        if (res.error.code === "INVALID_TOKEN") {
          setLinkInvalid(true);
        } else {
          setError(
            res.error.status === 429
              ? "Too many attempts. Wait a while and try again."
              : res.error.message || "The password could not be changed.",
          );
        }
      } else {
        navigate("/login?reset=1", { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The password could not be changed.");
    } finally {
      setLoading(false);
    }
  };

  const errorId = "reset-error";

  return (
    <AuthLayout>
      <AuthEyebrow icon={KeyRound}>Password reset</AuthEyebrow>

      {available === false ? (
        <>
          <h1 className="pg-auth__title">
            Reset by email is off
          </h1>
          <p className="pg-auth__lede">
            This instance cannot send email, so it cannot reset passwords. Ask your
            administrator to configure SMTP.
          </p>
        </>
      ) : mode === "forgot" ? (
        sentTo ? (
          <>
            <h1 className="pg-auth__title">Check your email</h1>
            <p className="pg-auth__lede">
              If an account uses{" "}
              <strong className="font-medium" style={{ color: "var(--p-ink)" }}>
                {sentTo}
              </strong>
              , a reset link is on its way. It works once and expires in {LINK_MINUTES}{" "}
              minutes. Check your spam folder if it does not arrive within a few minutes.
            </p>
          </>
        ) : (
          <>
            <h1 className="pg-auth__title">
              Forgot your password?
            </h1>
            <p className="pg-auth__lede">
              Enter your account's email address and we will send you a link to choose a new
              password.
            </p>
            <form onSubmit={handleRequest} className="mt-6 space-y-4" aria-busy={loading}>
              <div>
                <label htmlFor="reset-email" className="pg-label">
                  Email address
                </label>
                <input
                  id="reset-email"
                  name="email"
                  type="email"
                  required
                  autoFocus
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
              {error && <FormError id={errorId}>{error}</FormError>}
              <button
                type="submit"
                disabled={loading || available === null}
                className="pg-btn pg-btn--primary w-full"
              >
                <span>{loading ? "Sending..." : "Send reset link"}</span>
                {!loading && <ArrowGlyph />}
              </button>
            </form>
          </>
        )
      ) : linkInvalid ? (
        <>
          <h1 className="pg-auth__title">
            This link cannot be used
          </h1>
          <p className="pg-auth__lede">
            Reset links work once and expire after {LINK_MINUTES} minutes. Request a new one to
            continue.
          </p>
          <Link to="/forgot-password" className="pg-btn pg-btn--primary mt-6 w-full">
            <span>Request a new link</span>
            <ArrowGlyph />
          </Link>
        </>
      ) : (
        <>
          <h1 className="pg-auth__title">
            Choose a new password
          </h1>
          <p className="pg-auth__lede">
            Every device signed in to your account is signed out when you save it.
          </p>
          <form onSubmit={handleReset} className="mt-6 space-y-4" aria-busy={loading}>
            <div>
              <label htmlFor="reset-password" className="pg-label">
                New password
              </label>
              <div className="relative">
                <input
                  id="reset-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  required
                  autoFocus
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-describedby="reset-password-hint"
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
              <p id="reset-password-hint" className="pg-hint">
                At least 8 characters.
              </p>
            </div>
            <div>
              <label htmlFor="reset-confirm" className="pg-label">
                Repeat new password
              </label>
              <input
                id="reset-confirm"
                name="confirm"
                type={showPassword ? "text" : "password"}
                required
                minLength={8}
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                className="pg-input"
              />
            </div>
            {error && <FormError id={errorId}>{error}</FormError>}
            <button
              type="submit"
              disabled={loading}
              className="pg-btn pg-btn--primary w-full"
            >
              <span>{loading ? "Saving..." : "Save new password"}</span>
              {!loading && <ArrowGlyph />}
            </button>
          </form>
        </>
      )}

      <p className="pg-auth__foot text-center">
        <Link to="/login" className="pg-link">
          Back to sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
