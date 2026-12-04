import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { createHash } from "node:crypto";
import type { Pool } from "pg";

/**
 * Password reset by email, on top of Better Auth's built-in flow:
 * `POST /request-password-reset` mails a link, `GET /reset-password/:token` checks it and sends
 * the browser to the dashboard's reset page, `POST /reset-password` sets the new password. Better
 * Auth stores the token as a verification row that expires and is consumed in the same
 * transaction as the password write, and answers the request the same way whether or not the
 * address has an account. This module adds the expiry, session revocation, the per-IP and
 * per-address limits, and the follow-up after a reset.
 */

/** Lifetime of a reset link. */
export const RESET_TOKEN_TTL_SECONDS = 30 * 60;

export interface LimitRule {
  max: number;
  windowSeconds: number;
}

export const RESET_LIMITS = {
  /** Reset requests from one client IP. Over the limit: 429 (it says nothing about accounts). */
  requestPerIp: { max: 10, windowSeconds: 60 * 60 },
  /**
   * Reset mails to one address. Over the limit the request gets the usual answer and no mail is
   * sent, so the limit neither floods an inbox nor tells anyone whether the address exists.
   */
  requestPerAddress: { max: 3, windowSeconds: 60 * 60 },
  /** Token checks and new-password submissions from one client IP. Over the limit: 429. */
  resetPerIp: { max: 20, windowSeconds: 15 * 60 },
} as const satisfies Record<string, LimitRule>;

/**
 * Better Auth's answer to `POST /request-password-reset`, for known and unknown addresses alike.
 * The per-address limit returns the same body.
 */
export const RESET_REQUEST_RESPONSE = {
  status: true,
  message: "If this email exists in our system, check your email for the reset link",
} as const;

/** Fixed-window counters: `hit` counts one attempt and returns the attempts in the window. */
export interface LimitCounter {
  hit(key: string, windowSeconds: number): Promise<number>;
}

/** In-process counters, for tests. */
export function memoryLimitCounter(now: () => number = Date.now): LimitCounter {
  const windows = new Map<string, { start: number; hits: number }>();
  return {
    async hit(key, windowSeconds) {
      const at = now();
      const current = windows.get(key);
      if (!current || at - current.start >= windowSeconds * 1000) {
        windows.set(key, { start: at, hits: 1 });
        return 1;
      }
      current.hits += 1;
      return current.hits;
    },
  };
}

const LIMIT_TABLE = "uptime_auth_reset_limits";

/**
 * Counters in Postgres, shared by every auth replica. One atomic upsert per attempt, so parallel
 * requests cannot slip past the limit. Keys never hold an email address in clear text.
 */
export function postgresLimitCounter(pool: Pool): LimitCounter & {
  ensureTable(): Promise<void>;
  prune(): Promise<void>;
} {
  return {
    async ensureTable() {
      await pool.query(
        `CREATE TABLE IF NOT EXISTS ${LIMIT_TABLE} (
           key TEXT PRIMARY KEY,
           window_start TIMESTAMPTZ NOT NULL,
           hits INTEGER NOT NULL
         )`,
      );
    },
    async prune() {
      await pool.query(
        `DELETE FROM ${LIMIT_TABLE} WHERE window_start < NOW() - INTERVAL '1 day'`,
      );
    },
    async hit(key, windowSeconds) {
      const { rows } = await pool.query<{ hits: number }>(
        `INSERT INTO ${LIMIT_TABLE} AS l (key, window_start, hits) VALUES ($1, NOW(), 1)
         ON CONFLICT (key) DO UPDATE SET
           hits = CASE WHEN l.window_start <= NOW() - make_interval(secs => $2::double precision)
                       THEN 1 ELSE l.hits + 1 END,
           window_start = CASE WHEN l.window_start <= NOW() - make_interval(secs => $2::double precision)
                               THEN NOW() ELSE l.window_start END
         RETURNING hits`,
        [key, windowSeconds],
      );
      return Number(rows[0]?.hits ?? 1);
    },
  };
}

/** The address a reset request names, as Better Auth looks it up; null when it is not a string. */
export function normalizeAddress(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const address = email.trim().toLowerCase();
  return address === "" ? null : address;
}

/**
 * The client IP. The server's `/api/auth` proxy replaces `X-Forwarded-For` with exactly the one
 * address it resolved through TRUSTED_PROXIES, so the first entry is the client.
 */
export function clientIp(headers: Headers | undefined): string {
  const forwarded = headers?.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}

/** Counter key for an address: hashed, so the limit table holds no email addresses. */
export function addressKey(address: string): string {
  return `reset-address:${createHash("sha256").update(address).digest("hex")}`;
}

/** `hooks.before` middleware that applies {@link RESET_LIMITS} to the reset endpoints. */
export function passwordResetGuard(counter: LimitCounter) {
  return createAuthMiddleware(async (ctx) => {
    const isRequest = ctx.path === "/request-password-reset";
    if (!isRequest && ctx.path !== "/reset-password" && ctx.path !== "/reset-password/:token") {
      return;
    }
    const ip = clientIp(ctx.headers ?? ctx.request?.headers);
    const ipRule = isRequest ? RESET_LIMITS.requestPerIp : RESET_LIMITS.resetPerIp;
    const ipKey = `${isRequest ? "reset-request-ip" : "reset-ip"}:${ip}`;
    if ((await counter.hit(ipKey, ipRule.windowSeconds)) > ipRule.max) {
      throw new APIError("TOO_MANY_REQUESTS", {
        message: "Too many password reset attempts. Try again later.",
        code: "PASSWORD_RESET_RATE_LIMITED",
      });
    }
    if (!isRequest) return;
    const body: unknown = ctx.body;
    const address = normalizeAddress(
      body && typeof body === "object" && "email" in body ? body.email : undefined,
    );
    const addressRule = RESET_LIMITS.requestPerAddress;
    if (
      address &&
      (await counter.hit(addressKey(address), addressRule.windowSeconds)) > addressRule.max
    ) {
      return ctx.json({ ...RESET_REQUEST_RESPONSE });
    }
  });
}

type EmailAndPasswordOptions = NonNullable<BetterAuthOptions["emailAndPassword"]>;

/**
 * The `emailAndPassword` options that turn the reset flow on. `sendResetLink` must not wait for
 * the mail server: the request for a known address would otherwise take measurably longer than
 * for an unknown one.
 */
export function passwordResetOptions(deps: {
  sendResetLink: (to: string, url: string) => void;
  afterReset?: (user: { id: string; email: string }) => Promise<void>;
}): Pick<
  EmailAndPasswordOptions,
  | "sendResetPassword"
  | "resetPasswordTokenExpiresIn"
  | "revokeSessionsOnPasswordReset"
  | "onPasswordReset"
> {
  return {
    resetPasswordTokenExpiresIn: RESET_TOKEN_TTL_SECONDS,
    // Whoever had the old password, or a stolen session, is signed out everywhere.
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      deps.sendResetLink(user.email, url);
    },
    onPasswordReset: async ({ user }) => {
      await deps.afterReset?.(user);
    },
  };
}
