import { serve } from "@hono/node-server";
import { getMigrations } from "better-auth/db/migration";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { auth, enabledAuthProviders, pool } from "./auth.js";

const app = new Hono();

const trustedOrigins = (
  process.env.CORS_ORIGINS || "http://localhost:5173,http://localhost:4100"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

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
    return c.json({ ok: true, service: "pulsegrid-auth" });
  } catch (err) {
    return c.json({ ok: false, error: String(err) }, 500);
  }
});

// Public discovery endpoint for enabled SSO/OIDC/social providers & password auth toggle
app.get("/api/auth/providers", (c) => {
  return c.json({
    passwordEnabled: process.env.DISABLE_PASSWORD_AUTH !== "true",
    twoFactorEnabled: true,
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
    twoFactorEnabled?: boolean;
  };

  return c.json({
    authenticated: true,
    user: {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      role: userRecord.role ?? "user",
      banned: Boolean(userRecord.banned),
      twoFactorEnabled: Boolean(userRecord.twoFactorEnabled),
    },
    session: {
      id: session.session.id,
      activeOrganizationId:
        (session.session as { activeOrganizationId?: string | null })
          .activeOrganizationId ??
        memberships[0]?.organizationId ??
        null,
    },
    memberships,
  });
});

app.on(["POST", "GET", "OPTIONS"], "/api/auth/*", (c) => {
  return auth.handler(c.req.raw);
});

async function bootstrap() {
  console.log("[pulsegrid-auth] Running Better Auth database migrations...");
  const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(
    auth.options,
  );
  if (toBeCreated.length > 0 || toBeAdded.length > 0) {
    console.log(
      `[pulsegrid-auth] Applying schema updates: create=${toBeCreated.length}, alter=${toBeAdded.length}`,
    );
    await runMigrations();
  } else {
    console.log("[pulsegrid-auth] Auth schema is up to date.");
  }

  const port = Number(process.env.AUTH_PORT || 4101);
  serve(
    {
      fetch: app.fetch,
      port,
      hostname: "0.0.0.0",
    },
    (info) => {
      console.log(
        `[pulsegrid-auth] Listening on http://${info.address}:${info.port} (SSO providers: ${enabledAuthProviders.length})`,
      );
    },
  );
}

bootstrap().catch((err) => {
  console.error("[pulsegrid-auth] Fatal startup error:", err);
  process.exit(1);
});
