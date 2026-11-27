import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowGlyph, BrandMark } from "../components/BrandMark";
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
      "Multi-region confirmation and consecutive-failure checks eliminate single-node false positives.",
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
      }
      await onSuccess();
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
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
          PostgreSQL + TimescaleDB · Better Auth RBAC · Axum WebSocket Hub
        </div>
      </section>

      {/* Right authentication surface */}
      <main className="flex items-center justify-center px-6 py-10 sm:px-10 lg:px-14">
        <div className="pg-panel w-full max-w-[420px] p-7 sm:p-8">
          <h2 className="text-[24px] leading-[1.15] tracking-[-0.03em]">
            {mode === "register" ? "Create an account" : "Sign in to PulseGrid"}
          </h2>
          <p
            className="mt-2 text-[14px] leading-[1.55]"
            style={{ color: "var(--p-muted)" }}
          >
            {mode === "register"
              ? "The first registered user becomes the instance Server Admin and Default Workspace Owner."
              : "Enter your workspace credentials to access monitors, probes, and incidents."}
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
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
                  mode === "register" ? "new-password" : "current-password"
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
        </div>
      </main>
    </div>
  );
}
