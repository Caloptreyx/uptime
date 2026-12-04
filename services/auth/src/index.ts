import { serve } from "@hono/node-server";
import { getMigrations } from "better-auth/db/migration";
import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  auth,
  backfillVerifiedEmailsOnce,
  emailVerificationEnabled,
  enabledAuthProviders,
  inviteOnlySignup,
  passwordAuthEnabled,
  passwordResetEnabled,
  passwordSignupState,
  resetLimitCounter,
  pool,
  trustedOrigins,
} from "./auth.js";
import { smtp } from "./mailer.js";

const app = new Hono();

app.use(
  "/api/auth/*",
  cors({
    origin: trustedOrigins,
    allowHeaders: ["Content-Type", "Authorization", "Cookie"],
    allowMethods: ["POST", "GET", "OPTIONS", "PUT", "DELETE", "PATCH"],
    exposeHeaders: ["Content-Length", "Set-Cookie"],
    maxAge: 600,
    credentials: true,
  }),
);

app.get("/health", async (c) => {
  try {
    await pool.query("SELECT 1");
    return c.json({ ok: true, service: "uptime-auth" });
  } catch (err) {
    // The error text can name the database host or user; it stays in the log.
    console.error("[uptime-auth] Health check: database query failed:", err);
    return c.json({ ok: false, database: "error" }, 500);
  }
});

// Public discovery endpoint for enabled SSO/OIDC/social providers & password auth toggle
app.get("/api/auth/providers", async (c) => {
  const signup = await passwordSignupState();
  return c.json({
    passwordEnabled: passwordAuthEnabled,
    twoFactorEnabled: true,
    inviteOnly: inviteOnlySignup,
    // Password accounts must confirm their address before signing in (SMTP is configured).
    emailVerification: emailVerificationEnabled,
    passwordSignup: signup.open,
    passwordSignupClosedReason: signup.open ? null : signup.reason,
    // "Forgot password?" works: SMTP is configured and password sign-in is on.
    passwordReset: passwordResetEnabled,
    providers: enabledAuthProviders,
  });
});

// Internal endpoint used by Rust Axum server to verify session & hydrate org memberships
app.get("/internal/session", async (c) => {
  const session = await auth.api.getSession({
    headers: c.req.raw.headers,
  });
  if (!session) {
    return c.json({ authenticated: false }, 401);
  }

  const { rows: memberships } = await pool.query<{
    organizationId: string;
    role: string;
    name: string;
    slug: string;
  }>(
    `SELECT m."organizationId", m.role, o.name, o.slug
     FROM "member" m
     JOIN "organization" o ON o.id = m."organizationId"
     WHERE m."userId" = $1
     ORDER BY m."createdAt" ASC`,
    [session.user.id],
  );

  const userRecord = session.user as {
    role?: string;
    banned?: boolean;
    banExpires?: Date | string | null;
    twoFactorEnabled?: boolean;
  };
  // A timed ban that has run out no longer counts, even before Better Auth clears the flag.
  const banExpires = userRecord.banExpires
    ? new Date(userRecord.banExpires).getTime()
    : null;
  const banned =
    Boolean(userRecord.banned) && (banExpires === null || banExpires > Date.now());

  // The session keeps its active organization after the user leaves or is removed from it;
  // fall back to a workspace they still belong to instead of failing every request with 403.
  const sessionActiveOrgId =
    "activeOrganizationId" in session.session
      ? session.session.activeOrganizationId
      : null;
  const activeOrganizationId =
    memberships.find((m) => m.organizationId === sessionActiveOrgId)
      ?.organizationId ??
    memberships[0]?.organizationId ??
    null;

  return c.json({
    authenticated: true,
    user: {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      role: userRecord.role ?? "user",
      banned,
      twoFactorEnabled: Boolean(userRecord.twoFactorEnabled),
    },
    session: {
      id: session.session.id,
      activeOrganizationId,
    },
    memberships,
  });
});

app.on(["POST", "GET", "OPTIONS"], "/api/auth/*", (c) => {
  return auth.handler(c.req.raw);
});

async function bootstrap() {
  console.log("[uptime-auth] Running Better Auth database migrations...");
  const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(
    auth.options,
  );
  if (toBeCreated.length > 0 || toBeAdded.length > 0) {
    console.log(
      `[uptime-auth] Applying schema updates: create=${toBeCreated.length}, alter=${toBeAdded.length}`,
    );
    await runMigrations();
  } else {
    console.log("[uptime-auth] Auth schema is up to date.");
  }

  if (emailVerificationEnabled && smtp) {
    const backfilled = await backfillVerifiedEmailsOnce();
    if (backfilled !== null) {
      console.log(
        `[uptime-auth] Email verification enabled for the first time; marked ${backfilled} existing account(s) as verified.`,
      );
    }
    console.log(
      `[uptime-auth] Email verification: on (verification links are sent via ${smtp.host}:${smtp.port}).`,
    );
  } else {
    console.log(
      inviteOnlySignup
        ? "[uptime-auth] Email verification: off (SMTP_HOST/SMTP_FROM not set); invite-only password sign-up is limited to the first account."
        : "[uptime-auth] Email verification: off (SMTP_HOST/SMTP_FROM not set).",
    );
  }

  if (passwordResetEnabled) {
    await resetLimitCounter.ensureTable();
    // Expired limit windows are only bookkeeping; clear them hourly.
    setInterval(() => {
      resetLimitCounter.prune().catch((err: unknown) => {
        console.error("[uptime-auth] Could not prune password reset limits:", err);
      });
    }, 60 * 60 * 1000).unref();
    console.log("[uptime-auth] Password reset by email: on.");
  } else {
    console.log(
      passwordAuthEnabled
        ? "[uptime-auth] Password reset by email: off (SMTP_HOST/SMTP_FROM not set)."
        : "[uptime-auth] Password reset by email: off (password sign-in is disabled).",
    );
  }

  const port = Number(process.env.AUTH_PORT || process.env.PORT || 4101);
  serve(
    {
      fetch: app.fetch,
      port,
      hostname: "0.0.0.0",
    },
    (info) => {
      console.log(
        `[uptime-auth] Listening on http://${info.address}:${info.port} (SSO providers: ${enabledAuthProviders.length})`,
      );
    },
  );
}

bootstrap().catch((err) => {
  console.error("[uptime-auth] Fatal startup error:", err);
  process.exit(1);
});
