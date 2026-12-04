import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import {
  admin,
  genericOAuth,
  organization,
  twoFactor,
  type GenericOAuthConfig,
} from "better-auth/plugins";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import {
  passwordChangedMail,
  passwordResetMail,
  sendMailInBackground,
  smtp,
  verificationMail,
} from "./mailer.js";
import {
  RESET_TOKEN_TTL_SECONDS,
  passwordResetGuard,
  passwordResetOptions,
  postgresLimitCounter,
} from "./password-reset.js";

const databaseUrl =
  process.env.DATABASE_URL ||
  "postgres://pulsegrid:pulsegrid_dev@127.0.0.1:5439/pulsegrid";

export const pool = new Pool({
  connectionString: databaseUrl,
  max: 10,
});

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

// The first of these that is set wins. The Rust server (crates/server/src/config.rs) checks
// PUBLIC_URL before BETTER_AUTH_URL; the bundled compose files give both services the same
// value, so the order only matters when both are set to different URLs in one environment. Both
// orders are kept because changing either could move an existing deployment's cookie or
// callback URLs.
const rawBaseURLs =
  process.env.BETTER_AUTH_URL?.trim() ||
  process.env.PUBLIC_URL?.trim() ||
  process.env.SERVICE_URL_SERVER?.trim() ||
  process.env.SERVICE_FQDN_SERVER?.trim() ||
  process.env.RENDER_EXTERNAL_URL?.trim() ||
  (process.env.RAILWAY_PUBLIC_DOMAIN?.trim()
    ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim()}`
    : "") ||
  "http://localhost:4100";

const parsedBaseURLs = rawBaseURLs
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map(normalizeUrl);

const baseURL = parsedBaseURLs[0] || "http://localhost:4100";

/** The origin (scheme, lowercase host, port) of a URL or bare host; null when unparsable. */
function toOrigin(raw: string): string | null {
  try {
    return new URL(normalizeUrl(raw)).origin;
  } catch {
    return null;
  }
}

// Entries are reduced to their origin, matching the Rust server (config.rs), so that a trailing
// path or an uppercase host does not silently stop matching the browser's Origin header.
const configuredOrigins: string[] = [];
for (const candidate of [
  ...(
    process.env.CORS_ORIGINS || "http://localhost:5173,http://localhost:4100"
  ).split(","),
  ...parsedBaseURLs,
]) {
  if (!candidate.trim()) continue;
  const origin = toOrigin(candidate);
  if (origin === null || origin === "null") {
    console.warn(`[uptime-auth] Ignoring invalid origin: ${candidate.trim()}`);
  } else if (!configuredOrigins.includes(origin)) {
    configuredOrigins.push(origin);
  }
}

export const trustedOrigins = configuredOrigins;

/** The example value `.env.example` and older compose files shipped. */
const PLACEHOLDER_SECRET = "change_me_to_a_long_random_32_byte_secret_string";
/** Where a generated secret is kept so later boots (and other replicas) reuse it. */
const SECRET_TABLE = "uptime_auth_secret";

function isPlaceholderSecret(value: string): boolean {
  const v = value.trim();
  return v === PLACEHOLDER_SECRET || v.toLowerCase().includes("change_me");
}

async function hasUsers(): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ present: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM "user") AS present',
    );
    return Boolean(rows[0]?.present);
  } catch (err) {
    // 42P01 undefined_table: the auth schema is created after this module loads.
    if (err instanceof Error && "code" in err && err.code === "42P01") {
      return false;
    }
    throw err;
  }
}

async function storedSecret(): Promise<string | undefined> {
  const { rows } = await pool.query<{ secret: string }>(
    `SELECT secret FROM ${SECRET_TABLE} WHERE id = 1`,
  );
  return rows[0]?.secret;
}

/**
 * Better Auth signs session, OAuth state and 2FA trust cookies with this secret and encrypts
 * TOTP secrets with it. A real BETTER_AUTH_SECRET always wins. Without one (unset or the
 * published example value):
 * - a fresh instance (no users yet) generates a random secret and stores it in the database,
 *   so it survives restarts and is shared by every auth replica;
 * - an existing instance keeps the value it has been running with, because changing it would
 *   make stored TOTP secrets undecryptable and lock 2FA users out; it logs how to rotate.
 */
async function resolveSecret(): Promise<string> {
  const configured = process.env.BETTER_AUTH_SECRET?.trim();
  if (configured && !isPlaceholderSecret(configured)) {
    if (configured.length < 32) {
      console.warn(
        "[uptime-auth] BETTER_AUTH_SECRET is shorter than 32 characters; use a long random value (openssl rand -hex 32).",
      );
    }
    return configured;
  }

  await pool.query(
    `CREATE TABLE IF NOT EXISTS ${SECRET_TABLE} (
       id SMALLINT PRIMARY KEY CHECK (id = 1),
       secret TEXT NOT NULL,
       created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`,
  );
  const stored = await storedSecret();
  if (stored) {
    return stored;
  }

  if (await hasUsers()) {
    console.error(
      [
        "[uptime-auth] SECURITY: BETTER_AUTH_SECRET is unset or still the published example value.",
        "[uptime-auth] Anyone who knows it can forge signed cookies (for example the 2FA trust-device cookie).",
        "[uptime-auth] It is kept for now because accounts already exist and two-factor secrets are encrypted with it.",
        "[uptime-auth] To rotate: set BETTER_AUTH_SECRET to a new value (openssl rand -hex 32) on both the auth and",
        "[uptime-auth] server containers and restart. All sessions end, and users with two-factor authentication",
        "[uptime-auth] must have it reset (an admin removes their twoFactor row) and enrol again.",
      ].join("\n"),
    );
    return configured || PLACEHOLDER_SECRET;
  }

  const generated = randomBytes(32).toString("hex");
  await pool.query(
    `INSERT INTO ${SECRET_TABLE} (id, secret) VALUES (1, $1) ON CONFLICT (id) DO NOTHING`,
    [generated],
  );
  // Another replica may have won the insert; everyone uses the stored row.
  const secret = (await storedSecret()) ?? generated;
  console.log(
    `[uptime-auth] BETTER_AUTH_SECRET is not set; generated a random secret and stored it in the ${SECRET_TABLE} table.`,
  );
  return secret;
}

const secret = await resolveSecret();

export interface PublicAuthProvider {
  id: string;
  name: string;
  kind: "oidc" | "social";
}

function buildOidcProviders(): {
  configs: GenericOAuthConfig[];
  publicList: PublicAuthProvider[];
} {
  const configs: GenericOAuthConfig[] = [];
  const publicList: PublicAuthProvider[] = [];

  // Single OIDC provider via straightforward env vars (Authentik, Keycloak, Pocket ID, Okta, Entra, etc.)
  const oidcClientId = process.env.OIDC_CLIENT_ID?.trim();
  const oidcDiscovery = process.env.OIDC_DISCOVERY_URL?.trim();
  const oidcAuthUrl = process.env.OIDC_AUTH_URL?.trim();
  if (oidcClientId && (oidcDiscovery || oidcAuthUrl)) {
    const providerId = (process.env.OIDC_PROVIDER_ID || "oidc").trim();
    const providerName = (
      process.env.OIDC_PROVIDER_NAME || "Single Sign-On (OIDC)"
    ).trim();
    const scopes = (process.env.OIDC_SCOPES || "openid email profile")
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    configs.push({
      providerId,
      name: providerName,
      clientId: oidcClientId,
      clientSecret: process.env.OIDC_CLIENT_SECRET?.trim() || undefined,
      discoveryUrl: oidcDiscovery || undefined,
      authorizationUrl: oidcAuthUrl || undefined,
      tokenUrl: process.env.OIDC_TOKEN_URL?.trim() || undefined,
      userInfoUrl: process.env.OIDC_USERINFO_URL?.trim() || undefined,
      scopes,
      pkce: process.env.OIDC_PKCE !== "false",
    });
    publicList.push({ id: providerId, name: providerName, kind: "oidc" });
  }

  // Optional JSON array for multiple OIDC/OAuth2 IdPs
  const extraJson = process.env.OIDC_PROVIDERS_JSON?.trim();
  if (extraJson) {
    try {
      const parsed = JSON.parse(extraJson) as Array<{
        providerId: string;
        name?: string;
        clientId: string;
        clientSecret?: string;
        discoveryUrl?: string;
        authorizationUrl?: string;
        tokenUrl?: string;
        userInfoUrl?: string;
        scopes?: string[];
        pkce?: boolean;
      }>;
      if (Array.isArray(parsed)) {
        for (const p of parsed) {
          if (!p.providerId || !p.clientId) continue;
          configs.push({
            providerId: p.providerId,
            name: p.name || p.providerId,
            clientId: p.clientId,
            clientSecret: p.clientSecret,
            discoveryUrl: p.discoveryUrl,
            authorizationUrl: p.authorizationUrl,
            tokenUrl: p.tokenUrl,
            userInfoUrl: p.userInfoUrl,
            scopes: p.scopes ?? ["openid", "email", "profile"],
            pkce: p.pkce ?? true,
          });
          publicList.push({
            id: p.providerId,
            name: p.name || p.providerId,
            kind: "oidc",
          });
        }
      }
    } catch (err) {
      console.error("[uptime-auth] Invalid OIDC_PROVIDERS_JSON:", err);
    }
  }

  return { configs, publicList };
}

const oidc = buildOidcProviders();

const socialProviders: Record<
  string,
  { clientId: string; clientSecret: string }
> = {};
const publicProviders: PublicAuthProvider[] = [...oidc.publicList];

if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
  socialProviders.github = {
    clientId: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
  };
  publicProviders.push({ id: "github", name: "GitHub", kind: "social" });
}

if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  socialProviders.google = {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  };
  publicProviders.push({ id: "google", name: "Google", kind: "social" });
}

export const enabledAuthProviders = publicProviders;

/**
 * `DISABLE_SIGNUP=true`: only the first account and people with a pending invitation can
 * register. Invited people register by password only when their address can be verified
 * (SMTP configured); otherwise they use single sign-on or a social provider.
 */
export const inviteOnlySignup = process.env.DISABLE_SIGNUP === "true";

/** `DISABLE_PASSWORD_AUTH=true` turns email/password sign-in and sign-up off entirely. */
export const passwordAuthEnabled = process.env.DISABLE_PASSWORD_AUTH !== "true";

/**
 * Better Auth email verification is on exactly when the auth service can send mail. Then a
 * password account must confirm its address before it can sign in, and invitations can only be
 * viewed, accepted or declined from a verified address, so registering someone else's invited
 * address no longer lets you join their workspace.
 */
export const emailVerificationEnabled = smtp !== null;

const VERIFICATION_LINK_TTL_SECONDS = 60 * 60;

/**
 * Password reset by email needs mail and password sign-in. Without SMTP the dashboard hides
 * "Forgot password?" and Better Auth refuses the reset endpoints.
 */
export const passwordResetEnabled = emailVerificationEnabled && passwordAuthEnabled;

/** Per-IP and per-address reset limits, in Postgres so every auth replica shares them. */
export const resetLimitCounter = postgresLimitCounter(pool);

/** Records when verification was first enabled, so the backfill below runs exactly once. */
const EMAIL_VERIFICATION_MARKER_TABLE = "uptime_auth_email_verification";

/**
 * The first boot with email verification on marks every existing user as verified, so turning
 * SMTP on does not lock out accounts that registered while there was no way to verify them.
 * One transaction under an advisory lock creates the marker table, claims the single marker
 * row and runs the update, so concurrent replicas cannot both backfill (or race the CREATE).
 * Returns how many users were marked, or null when the backfill had already happened.
 */
export async function backfillVerifiedEmailsOnce(): Promise<number | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('uptime:email-verification-backfill'))",
    );
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${EMAIL_VERIFICATION_MARKER_TABLE} (
         id SMALLINT PRIMARY KEY CHECK (id = 1),
         enabled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
         backfilled_users INTEGER NOT NULL DEFAULT 0
       )`,
    );
    const claimed = await client.query(
      `INSERT INTO ${EMAIL_VERIFICATION_MARKER_TABLE} (id) VALUES (1)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
    );
    if (claimed.rowCount === 0) {
      await client.query("COMMIT");
      return null;
    }
    const updated = await client.query(
      `UPDATE "user" SET "emailVerified" = TRUE, "updatedAt" = NOW()
       WHERE "emailVerified" IS NOT TRUE`,
    );
    const count = updated.rowCount ?? 0;
    await client.query(
      `UPDATE ${EMAIL_VERIFICATION_MARKER_TABLE} SET backfilled_users = $1 WHERE id = 1`,
      [count],
    );
    await client.query("COMMIT");
    return count;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export type PasswordSignupState =
  | { open: true }
  | {
      open: false;
      reason: "password_auth_disabled" | "invite_only_without_email_verification";
    };

/**
 * Whether the email/password sign-up form can create an account right now. Invite-only
 * instances without SMTP accept a password sign-up only for the very first account: an
 * invitation is bound to an email address, and without verification anyone could register
 * that address by password and accept the invitation in its owner's place.
 */
export async function passwordSignupState(): Promise<PasswordSignupState> {
  if (!passwordAuthEnabled) {
    return { open: false, reason: "password_auth_disabled" };
  }
  if (inviteOnlySignup && !emailVerificationEnabled && (await hasUsers())) {
    return { open: false, reason: "invite_only_without_email_verification" };
  }
  return { open: true };
}

const plugins = [
  admin({
    defaultRole: "user",
    adminRoles: ["admin"],
  }),
  organization({
    allowUserToCreateOrganization: true,
    creatorRole: "owner",
    membershipLimit: 500,
    // Monitors, status pages, tokens and incidents reference organizations without foreign
    // keys, so deleting one through the raw API would leave its monitors running and its
    // status pages public. Keep deletion off until a cleanup flow exists.
    disableOrganizationDeletion: true,
    // An invitation belongs to an email address; only someone who proved they own it may see,
    // accept or decline it. Without SMTP nobody could verify, so the gate stays off and
    // invite-only instances close password sign-up instead (see passwordSignupState).
    requireEmailVerificationOnInvitation: emailVerificationEnabled,
  }),
  twoFactor({
    issuer: process.env.TWO_FACTOR_ISSUER || process.env.TOTP_ISSUER || "Uptime",
  }),
  ...(oidc.configs.length > 0
    ? [genericOAuth({ config: oidc.configs })]
    : []),
];

export const auth = betterAuth({
  appName: "Uptime",
  baseURL,
  secret,
  database: pool,
  trustedOrigins,
  emailAndPassword: {
    enabled: passwordAuthEnabled,
    autoSignIn: true,
    minPasswordLength: 8,
    // Sign-up then returns no session; the dashboard tells the user to check their inbox.
    requireEmailVerification: emailVerificationEnabled,
    ...(passwordResetEnabled
      ? passwordResetOptions({
          sendResetLink: (to, url) =>
            sendMailInBackground(
              passwordResetMail({
                to,
                url,
                appName: "Uptime",
                expiresInMinutes: RESET_TOKEN_TTL_SECONDS / 60,
              }),
              "password reset",
            ),
          afterReset: async (user) => {
            // Opening the emailed link proved the address is theirs.
            await pool.query(
              `UPDATE "user" SET "emailVerified" = TRUE, "updatedAt" = NOW()
               WHERE id = $1 AND "emailVerified" IS NOT TRUE`,
              [user.id],
            );
            sendMailInBackground(
              passwordChangedMail({ to: user.email, appName: "Uptime" }),
              "password changed",
            );
          },
        })
      : {}),
  },
  ...(passwordResetEnabled
    ? { hooks: { before: passwordResetGuard(resetLimitCounter) } }
    : {}),
  emailVerification: {
    sendOnSignUp: emailVerificationEnabled,
    // Off: a sign-in by an unverified account fails with EMAIL_NOT_VERIFIED and the dashboard
    // offers a "send a new link" button, which also carries the dashboard callback URL (the
    // sign-in request cannot: a callbackURL there makes the client redirect on success).
    // This avoids a mail on every attempt; Better Auth's resend endpoint handles the rest.
    sendOnSignIn: false,
    autoSignInAfterVerification: true,
    expiresIn: VERIFICATION_LINK_TTL_SECONDS,
    // Left unset without SMTP, so the resend endpoint reports that verification is off.
    sendVerificationEmail: emailVerificationEnabled
      ? async ({ user, url }) => {
          sendMailInBackground(
            verificationMail({
              to: user.email,
              url,
              appName: "Uptime",
              expiresInMinutes: VERIFICATION_LINK_TTL_SECONDS / 60,
            }),
            "verification",
          );
        }
      : undefined,
  },
  socialProviders,
  session: {
    expiresIn: 60 * 60 * 24 * 14, // 14 days
    updateAge: 60 * 60 * 24, // refresh daily
  },
  plugins,
  databaseHooks: {
    user: {
      create: {
        before: async (user, context) => {
          // The first account can always register (it becomes the server admin in `after`).
          if (inviteOnlySignup && (await hasUsers())) {
            // Without verification, a password sign-up proves nothing about the address, so it
            // must not be able to claim someone's invitation. SSO and social sign-ups (other
            // paths) still go through the invitation check below.
            if (context?.path === "/sign-up/email" && !emailVerificationEnabled) {
              throw new APIError("FORBIDDEN", {
                message:
                  "Password sign-up on this invitation-only instance is closed because email addresses cannot be verified (SMTP is not configured). Use single sign-on, or ask an admin to configure SMTP.",
                code: "SIGNUP_PASSWORD_CLOSED",
              });
            }
            // Invite-only instances still let invited people create their account, so the
            // invitation link a workspace admin shares keeps working.
            const { rows: invites } = await pool.query(
              `SELECT 1 FROM "invitation"
               WHERE lower(email) = lower($1) AND status = 'pending' AND "expiresAt" > NOW()
               LIMIT 1`,
              [user.email],
            );
            if (invites.length === 0) {
              throw new APIError("FORBIDDEN", {
                message:
                  "Sign-ups on this instance are invitation-only. Ask a workspace admin to invite this email address.",
                code: "SIGNUP_INVITE_ONLY",
              });
            }
          }
          return { data: user };
        },
        after: async (user) => {
          // Runs once the new user row is committed. The very first account becomes Server
          // Admin and gets a default workspace. Deciding here, in one transaction under an
          // advisory lock, means two simultaneous first sign-ups cannot both become admin
          // (a count taken before the insert could not tell them apart).
          const client = await pool.connect();
          try {
            await client.query("BEGIN");
            await client.query(
              "SELECT pg_advisory_xact_lock(hashtext('uptime:first-user-bootstrap'))",
            );
            await client.query(
              `UPDATE "user" u SET role = 'admin', "updatedAt" = NOW()
               WHERE u.id = $1
                 AND NOT EXISTS (
                   SELECT 1 FROM "user" o
                   WHERE o.id <> u.id AND (o."createdAt", o.id) < (u."createdAt", u.id)
                 )`,
              [user.id],
            );
            const { rows } = await client.query<{ count: string }>(
              'SELECT COUNT(*)::text AS count FROM "organization"',
            );
            const orgCount = Number(rows[0]?.count ?? "0");
            if (orgCount === 0) {
              const orgId = crypto.randomUUID();
              const memberId = crypto.randomUUID();
              const slug = "default";
              await client.query(
                'INSERT INTO "organization" (id, name, slug, "createdAt") VALUES ($1, $2, $3, NOW()) ON CONFLICT DO NOTHING',
                [orgId, "Default Workspace", slug],
              );
              await client.query(
                'INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, $4, NOW()) ON CONFLICT DO NOTHING',
                [memberId, orgId, user.id, "owner"],
              );
            }
            await client.query("COMMIT");
          } catch (err) {
            await client.query("ROLLBACK").catch(() => undefined);
            console.error("Failed to bootstrap the first account:", err);
          } finally {
            client.release();
          }
        },
      },
    },
    session: {
      create: {
        before: async (session) => {
          // Automatically attach the user's first organization as activeOrganizationId if unset
          if (!session.activeOrganizationId) {
            try {
              const { rows } = await pool.query<{ organizationId: string }>(
                'SELECT "organizationId" FROM "member" WHERE "userId" = $1 ORDER BY "createdAt" ASC LIMIT 1',
                [session.userId],
              );
              if (rows[0]?.organizationId) {
                return {
                  data: {
                    ...session,
                    activeOrganizationId: rows[0].organizationId,
                  },
                };
              }
            } catch {
              // ignore if table not ready yet
            }
          }
          return { data: session };
        },
      },
    },
  },
});
