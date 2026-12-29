import { cimd } from "@better-auth/cimd";
import { kyselyAdapter } from "@better-auth/kysely-adapter";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";
import { createCimdFetcher } from "./cimd-fetch.js";

export type CompanyRole = "admin" | "member";

export interface AuthenticatedContext {
  userId: string;
  orgId: string;
  role: CompanyRole;
  email?: string;
}

interface AuthDatabaseSchema {
  organization: {
    id: string;
    name: string;
    slug: string;
    logo: string | null;
    createdAt: string;
    metadata: string | null;
  };
  member: {
    id: string;
    organizationId: string;
    userId: string;
    role: string;
    createdAt: string;
  };
  user: {
    id: string;
    name: string;
    email: string;
  };
}

export function createKyselyForD1(db: D1Database): Kysely<AuthDatabaseSchema> {
  return new Kysely<AuthDatabaseSchema>({
    dialect: new D1Dialect({ database: db }),
  });
}

function normalizeCompanyRole(rawRole: string): CompanyRole {
  return rawRole === "admin" || rawRole === "owner" ? "admin" : "member";
}

export async function ensurePersonalOrganization(
  db: D1Database,
  user: { id: string; name?: string | null; email?: string | null },
): Promise<string> {
  const existing = await db
    .prepare("SELECT organizationId FROM member WHERE userId = ? LIMIT 1")
    .bind(user.id)
    .first<{ organizationId: string }>();

  if (existing?.organizationId) {
    return existing.organizationId;
  }

  const orgId = `org_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const memberId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const displayName =
    user.name?.trim() || user.email?.split("@")[0] || "Personal";
  const slug = `personal-${user.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10)}-${crypto.randomUUID().slice(0, 6)}`;
  const now = new Date().toISOString();

  await db
    .prepare(
      "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
    )
    .bind(orgId, `${displayName}'s Company`, slug, now)
    .run();

  await db
    .prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(memberId, orgId, user.id, "admin", now)
    .run();

  return orgId;
}

export async function resolveMemberAccess(
  db: D1Database,
  userId: string,
  orgId: string,
): Promise<{ role: CompanyRole } | null> {
  const row = await db
    .prepare(
      "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
    )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!row) {
    return null;
  }

  return { role: normalizeCompanyRole(row.role) };
}

export async function listUserOrganizations(
  db: D1Database,
  userId: string,
): Promise<Array<{ id: string; name: string; slug: string; role: string }>> {
  const result = await db
    .prepare(
      `SELECT o.id AS id, o.name AS name, o.slug AS slug, m.role AS role
       FROM member m
       INNER JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC`,
    )
    .bind(userId)
    .all<{ id: string; name: string; slug: string; role: string }>();

  return result.results ?? [];
}

export function resolveEffectiveBaseUrl(
  requestUrl: string,
  configuredBaseUrl?: string,
): string {
  const parsedRequest = new URL(requestUrl);
  if (
    parsedRequest.hostname === "localhost" ||
    parsedRequest.hostname === "127.0.0.1"
  ) {
    return parsedRequest.origin;
  }

  if (configuredBaseUrl) {
    return new URL(configuredBaseUrl).origin;
  }

  return parsedRequest.origin;
}

export function createBetterAuthPlugins(options: {
  resource: string;
  resolveOrgId: (userId: string, activeOrgId?: string | null) => Promise<string>;
}) {
  return [
    jwt(),
    organization({
      creatorRole: "admin",
    }),
    mcp({
      loginPage: "/login",
      consentPage: "/consent",
      resource: options.resource,
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      scopes: ["openid", "profile", "email", "offline_access", "sales:read", "sales:write"],
      postLogin: {
        page: "/consent",
        shouldRedirect: async () => false,
        consentReferenceId: async ({ user, session }) => {
          const activeOrgId =
            typeof session.activeOrganizationId === "string"
              ? session.activeOrganizationId
              : null;
          return options.resolveOrgId(user.id, activeOrgId);
        },
      },
      customAccessTokenClaims: async ({ user, referenceId }) => {
        if (!user?.id) {
          return {};
        }
        const orgId = await options.resolveOrgId(user.id, referenceId ?? null);
        return {
          org_id: orgId,
        };
      },
    }),
    cimd({
      fetchClientMetadataResource: createCimdFetcher(),
      metadataProfile: "mcp-2026-07-28",
    }),
  ];
}

export function createAuth(options: {
  db: D1Database;
  secret: string;
  baseURL: string;
}) {
  const kysely = createKyselyForD1(options.db);
  const resource = `${options.baseURL}/mcp`;

  const resolveOrgId = async (
    userId: string,
    preferredOrgId?: string | null,
  ): Promise<string> => {
    if (preferredOrgId) {
      const access = await resolveMemberAccess(
        options.db,
        userId,
        preferredOrgId,
      );
      if (access) {
        return preferredOrgId;
      }
    }
    return ensurePersonalOrganization(options.db, { id: userId });
  };

  return betterAuth({
    baseURL: options.baseURL,
    secret: options.secret,
    database: kyselyAdapter(kysely, { type: "sqlite" }),
    emailAndPassword: {
      enabled: true,
    },
    trustedOrigins: [
      options.baseURL,
      "https://claude.ai",
      "https://chatgpt.com",
    ],
    plugins: createBetterAuthPlugins({
      resource,
      resolveOrgId,
    }),
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await ensurePersonalOrganization(options.db, {
              id: user.id,
              name: user.name,
              email: user.email,
            });
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const existingActive = (
              session as { activeOrganizationId?: string | null }
            ).activeOrganizationId;
            if (existingActive) {
              return { data: session };
            }
            const orgId = await ensurePersonalOrganization(options.db, {
              id: session.userId,
            });
            return {
              data: {
                ...session,
                activeOrganizationId: orgId,
              },
            };
          },
        },
      },
    },
  });
}
