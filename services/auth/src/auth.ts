import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import {
  admin,
  genericOAuth,
  organization,
  twoFactor,
  type GenericOAuthConfig,
} from "better-auth/plugins";
import { Pool } from "pg";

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

const configuredOrigins = (
  process.env.CORS_ORIGINS || "http://localhost:5173,http://localhost:4100"
)
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, ""))
  .filter(Boolean);

for (const candidate of parsedBaseURLs) {
  try {
    const origin = new URL(candidate).origin;
    if (
      !configuredOrigins.some(
        (o) => o.toLowerCase() === origin.toLowerCase(),
      )
    ) {
      configuredOrigins.push(origin);
    }
  } catch {
    // ignore malformed URL
  }
}

export const trustedOrigins = configuredOrigins;

const PLACEHOLDER_SECRET = "change_me_to_a_long_random_32_byte_secret_string";
const secret = process.env.BETTER_AUTH_SECRET || PLACEHOLDER_SECRET;
if (secret === PLACEHOLDER_SECRET) {
  console.warn(
    "[uptime-auth] BETTER_AUTH_SECRET is unset or still the example value; set a long random secret before exposing this instance.",
  );
}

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

/** `DISABLE_SIGNUP=true`: only the first account and people with a pending invitation can register. */
export const inviteOnlySignup = process.env.DISABLE_SIGNUP === "true";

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
    enabled: process.env.DISABLE_PASSWORD_AUTH !== "true",
    autoSignIn: true,
    minPasswordLength: 8,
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
        before: async (user) => {
          // Promote the very first registered user to Server Admin automatically
          const { rows } = await pool.query<{ count: string }>(
            'SELECT COUNT(*)::text AS count FROM "user"',
          );
          const count = Number(rows[0]?.count ?? "0");
          if (count === 0) {
            return {
              data: {
                ...user,
                role: "admin",
              },
            };
          }
          if (inviteOnlySignup) {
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
          // Give the first user a default workspace organization automatically
          try {
            const { rows } = await pool.query<{ count: string }>(
              'SELECT COUNT(*)::text AS count FROM "organization"',
            );
            const orgCount = Number(rows[0]?.count ?? "0");
            if (orgCount === 0) {
              const orgId = crypto.randomUUID();
              const memberId = crypto.randomUUID();
              const slug = "default";
              await pool.query(
                'INSERT INTO "organization" (id, name, slug, "createdAt") VALUES ($1, $2, $3, NOW()) ON CONFLICT DO NOTHING',
                [orgId, "Default Workspace", slug],
              );
              await pool.query(
                'INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, $4, NOW()) ON CONFLICT DO NOTHING',
                [memberId, orgId, user.id, "owner"],
              );
            }
          } catch (err) {
            console.error("Failed to bootstrap default organization:", err);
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
