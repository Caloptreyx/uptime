import { betterAuth } from "better-auth";
import { admin, organization } from "better-auth/plugins";
import { Pool } from "pg";

const databaseUrl =
  process.env.DATABASE_URL ||
  "postgres://pulsegrid:pulsegrid_dev@127.0.0.1:5439/pulsegrid";

export const pool = new Pool({
  connectionString: databaseUrl,
  max: 10,
});

const trustedOrigins = (
  process.env.CORS_ORIGINS || "http://localhost:5173,http://localhost:4100"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const baseURL = process.env.BETTER_AUTH_URL || "http://localhost:4100";
const secret =
  process.env.BETTER_AUTH_SECRET ||
  "change_me_to_a_long_random_32_byte_secret_string";

export const auth = betterAuth({
  appName: "PulseGrid",
  baseURL,
  secret,
  database: pool,
  trustedOrigins,
  emailAndPassword: {
    enabled: true,
    autoSignIn: true,
    minPasswordLength: 8,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 14, // 14 days
    updateAge: 60 * 60 * 24, // refresh daily
  },
  plugins: [
    admin({
      defaultRole: "user",
      adminRoles: ["admin"],
    }),
    organization({
      allowUserToCreateOrganization: true,
      creatorRole: "owner",
      membershipLimit: 500,
    }),
  ],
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
