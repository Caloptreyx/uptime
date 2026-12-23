import { type FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { type AuthProvidersResponse, api } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { AuthLayout, FormMessage, PasswordInput } from "./auth/AuthLayout";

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
  const errorMessage = error && (
    <FormMessage id={errorId} failed>
      {error}
    </FormMessage>
  );
  const footer = (
    <Link to="/login" className="pg-link">
      Back to sign in
    </Link>
  );

  if (available === false) {
    return (
      <AuthLayout title="Reset is off" lede="This server cannot send email, so it cannot reset passwords." footer={footer}>
        <p>Ask its administrator to set up SMTP, or to help you back into your account.</p>
      </AuthLayout>
    );
  }

  if (mode === "forgot") {
    if (sentTo) {
      return (
        <AuthLayout
          title="Check your email"
          lede={`If an account uses that address, a reset link is on its way. It works once, within ${LINK_MINUTES} minutes.`}
          footer={footer}
        >
          <p className="pg-muted">Requested for</p>
          <p className="text-[21px] font-semibold [overflow-wrap:anywhere]">{sentTo}</p>
          <p className="mt-4">Nothing after a few minutes? Look in your spam folder.</p>
        </AuthLayout>
      );
    }
    return (
      <AuthLayout title="Forgot password" lede="We email you a link to choose a new one." footer={footer}>
        <form onSubmit={handleRequest} className="space-y-5" aria-busy={loading}>
          <div>
            <label htmlFor="reset-email" className="pg-label">
              Email address
            </label>
            <input
              id="reset-email"
              name="email"
              type="email"
              required
              // biome-ignore lint/a11y/noAutofocus: the only field of this step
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
          {errorMessage}
          <button type="submit" disabled={loading || available === null} className="pg-btn pg-btn--primary w-full">
            {loading ? "Sending" : "Send reset link"}
          </button>
        </form>
      </AuthLayout>
    );
  }

  if (linkInvalid) {
    return (
      <AuthLayout
        title="Link expired"
        lede={`A reset link works once and for ${LINK_MINUTES} minutes. This one can no longer be used.`}
        footer={footer}
      >
        <Link to="/forgot-password" className="pg-btn pg-btn--primary w-full">
          Get a new link
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="New password"
      lede="Saving it signs out every device that uses your account."
      footer={footer}
    >
      <form onSubmit={handleReset} className="space-y-5" aria-busy={loading}>
        <PasswordInput
          id="reset-password"
          name="password"
          label="New password"
          hint="At least 8 characters."
          autoComplete="new-password"
          autoFocus
          value={password}
          onChange={setPassword}
        />
        <PasswordInput
          id="reset-confirm"
          name="confirm"
          label="New password again"
          autoComplete="new-password"
          value={confirm}
          onChange={setConfirm}
          errorId={error ? errorId : undefined}
        />
        {errorMessage}
        <button type="submit" disabled={loading} className="pg-btn pg-btn--primary w-full">
          {loading ? "Saving" : "Save new password"}
        </button>
      </form>
    </AuthLayout>
  );
}
