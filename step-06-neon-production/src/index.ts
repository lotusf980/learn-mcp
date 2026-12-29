import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { type McpRequestContext, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import {
  type AuthenticatedContext,
  createAuth,
  ensurePersonalOrganization,
  listUserOrganizations,
  resolveEffectiveBaseUrl,
  resolveMemberAccess,
} from "./auth.js";
import type { DatabaseBinding } from "./db.js";
import {
  renderAccountPage,
  renderConsentPage,
  renderLoginPage,
} from "./pages.js";
import { registerSalesTools } from "./sales-tools.js";

type Step06Env = Env & {
  HYPERDRIVE?: Hyperdrive;
  DATABASE_URL?: string;
};

function getAuthenticatedContext(ctx: McpRequestContext): AuthenticatedContext {
  const extra = ctx.authInfo?.extra as AuthenticatedContext | undefined;
  if (!extra?.userId || !extra?.orgId || !extra?.role) {
    throw new Error("Missing verified authentication context for MCP request.");
  }
  return extra;
}

function withCorsHeaders(response: Response, request?: Request): Response {
  const headers = new Headers(response.headers);
  const origin = request?.headers.get("origin");
  if (!headers.has("Access-Control-Allow-Origin")) {
    headers.set("Access-Control-Allow-Origin", origin ?? "*");
  }
  if (origin) {
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.append("Vary", "Origin");
  }
  if (!headers.has("Access-Control-Allow-Methods")) {
    headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  }
  if (!headers.has("Access-Control-Allow-Headers")) {
    headers.set(
      "Access-Control-Allow-Headers",
      "Content-Type, Accept, Authorization, mcp-session-id, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
    );
  }
  const expose = headers.get("Access-Control-Expose-Headers");
  if (!expose) {
    headers.set(
      "Access-Control-Expose-Headers",
      "WWW-Authenticate, mcp-session-id",
    );
  } else if (!expose.toLowerCase().includes("www-authenticate")) {
    headers.set("Access-Control-Expose-Headers", `${expose}, WWW-Authenticate`);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonRpcHttpError(
  status: number,
  code: number,
  message: string,
  request?: Request,
): Response {
  return withCorsHeaders(
    Response.json(
      {
        jsonrpc: "2.0",
        error: { code, message },
        id: null,
      },
      { status },
    ),
    request,
  );
}

function resolveDbBinding(workerEnv: Step06Env): DatabaseBinding | null {
  if (!workerEnv.HYPERDRIVE && !workerEnv.DATABASE_URL) {
    return null;
  }
  return {
    hyperdrive: workerEnv.HYPERDRIVE,
    databaseUrl: workerEnv.DATABASE_URL,
  };
}

/**
 * Builds a fresh stateless McpServer per authenticated request with production
 * Hyperdrive + transaction-scoped RLS sales tools for the verified `orgId`.
 */
function createServer(
  ctx: McpRequestContext,
  dbBinding: DatabaseBinding,
): McpServer {
  const authCtx = getAuthenticatedContext(ctx);
  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "0.1.0",
  });

  registerSalesTools(server, authCtx, dbBinding);
  return server;
}

const mcpHandler = createMcpHandler((ctx) => {
  const workerEnv = env as Step06Env;
  const dbBinding = resolveDbBinding(workerEnv);
  if (!dbBinding) {
    throw new Error("Neither HYPERDRIVE binding nor DATABASE_URL is configured.");
  }
  return createServer(ctx, dbBinding);
});

export default {
  async fetch(
    request: Request,
    workerEnv: Step06Env,
    _ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const baseURL = resolveEffectiveBaseUrl(
      request.url,
      workerEnv.BETTER_AUTH_URL,
    );

    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-06",
        status: "ok",
        mcpEndpoint: "/mcp",
        hyperdriveBound: Boolean(workerEnv.HYPERDRIVE),
        protectedResourceMetadata: "/.well-known/oauth-protected-resource/mcp",
        authorizationServerMetadata: "/.well-known/oauth-authorization-server",
      });
    }

    const secret = workerEnv.BETTER_AUTH_SECRET;
    if (!secret) {
      return Response.json(
        { error: "BETTER_AUTH_SECRET is not configured." },
        { status: 500 },
      );
    }

    const auth = createAuth({
      db: workerEnv.DB,
      secret,
      baseURL,
    });

    // 1. OAuth discovery metadata endpoints.
    if (
      url.pathname === "/.well-known/oauth-authorization-server" ||
      url.pathname === "/.well-known/oauth-authorization-server/api/auth"
    ) {
      if (request.method === "OPTIONS") {
        return withCorsHeaders(new Response(null, { status: 204 }), request);
      }
      return withCorsHeaders(
        await oauthProviderAuthServerMetadata(auth)(request),
        request,
      );
    }

    if (
      url.pathname === "/.well-known/openid-configuration" ||
      url.pathname === "/.well-known/openid-configuration/api/auth"
    ) {
      if (request.method === "OPTIONS") {
        return withCorsHeaders(new Response(null, { status: 204 }), request);
      }
      return withCorsHeaders(
        await oauthProviderOpenIdConfigMetadata(auth)(request),
        request,
      );
    }

    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      if (request.method === "OPTIONS") {
        return withCorsHeaders(new Response(null, { status: 204 }), request);
      }
      return withCorsHeaders(await auth.handler(request), request);
    }

    // 2. Interactive browser login, account, and consent pages.
    if (request.method === "GET" && url.pathname === "/login") {
      return new Response(renderLoginPage(), {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    if (
      request.method === "GET" &&
      (url.pathname === "/account" || url.pathname === "/account/")
    ) {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session?.user) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: `${baseURL}/login?next=%2Faccount`,
            "Cache-Control": "no-store",
          },
        });
      }

      const fallbackOrgId = await ensurePersonalOrganization(workerEnv.DB, {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      });
      const organizations = await listUserOrganizations(
        workerEnv.DB,
        session.user.id,
      );
      const sessionActiveOrgId = (
        session.session as { activeOrganizationId?: string | null }
      ).activeOrganizationId;
      const activeOrgId =
        organizations.find((org) => org.id === sessionActiveOrgId)?.id ??
        organizations[0]?.id ??
        fallbackOrgId;

      return new Response(
        renderAccountPage({
          userName: session.user.name,
          userEmail: session.user.email,
          userId: session.user.id,
          activeOrgId,
          organizations,
          mcpUrl: `${baseURL}/mcp`,
        }),
        {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          },
        },
      );
    }

    if (request.method === "GET" && url.pathname === "/consent") {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session?.user) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: `${baseURL}/login${url.search}`,
            "Cache-Control": "no-store",
          },
        });
      }

      const fallbackOrgId = await ensurePersonalOrganization(workerEnv.DB, {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      });
      const organizations = await listUserOrganizations(
        workerEnv.DB,
        session.user.id,
      );
      const activeOrgId =
        (session.session as { activeOrganizationId?: string | null })
          .activeOrganizationId ?? fallbackOrgId;

      return new Response(
        renderConsentPage({
          userEmail: session.user.email,
          clientId: url.searchParams.get("client_id") ?? "",
          scope: url.searchParams.get("scope") ?? "",
          organizations,
          activeOrganizationId: activeOrgId,
        }),
        {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          },
        },
      );
    }

    // 3. Better Auth endpoints (/api/auth/*).
    if (url.pathname.startsWith("/api/auth/")) {
      if (request.method === "OPTIONS") {
        return withCorsHeaders(new Response(null, { status: 204 }), request);
      }
      return withCorsHeaders(await auth.handler(request), request);
    }

    // 4. Protected MCP endpoint (/mcp).
    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") {
        return withCorsHeaders(new Response(null, { status: 204 }), request);
      }

      if (!resolveDbBinding(workerEnv)) {
        return jsonRpcHttpError(
          500,
          -32603,
          "Server misconfiguration: HYPERDRIVE binding or DATABASE_URL is not configured.",
          request,
        );
      }

      const protectedMcp = requireMcpAuth(
        auth,
        async (verifiedRequest, accessTokenClaims) => {
          const userId =
            typeof accessTokenClaims.sub === "string"
              ? accessTokenClaims.sub
              : undefined;
          const orgId =
            typeof accessTokenClaims.org_id === "string"
              ? accessTokenClaims.org_id
              : undefined;

          if (!userId || !orgId) {
            return jsonRpcHttpError(
              403,
              -32000,
              "Forbidden: access token is missing verified user or company claims.",
              request,
            );
          }

          // Re-check live membership and role in D1 on every request.
          const memberAccess = await resolveMemberAccess(
            workerEnv.DB,
            userId,
            orgId,
          );
          if (!memberAccess) {
            return jsonRpcHttpError(
              403,
              -32000,
              "Forbidden: user is no longer a member of the authorized company.",
              request,
            );
          }

          const authCtx: AuthenticatedContext = {
            userId,
            orgId,
            role: memberAccess.role,
            email:
              typeof accessTokenClaims.email === "string"
                ? accessTokenClaims.email
                : undefined,
          };

          const response = await mcpHandler.fetch(verifiedRequest, {
            authInfo: {
              token: "",
              clientId: String(accessTokenClaims.azp ?? "mcp"),
              scopes:
                typeof accessTokenClaims.scope === "string"
                  ? accessTokenClaims.scope.split(" ").filter(Boolean)
                  : [],
              extra: authCtx as unknown as Record<string, unknown>,
            },
          });

          return withCorsHeaders(response, request);
        },
        {
          resource: `${baseURL}/mcp`,
        },
      );

      return withCorsHeaders(await protectedMcp(request), request);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Step06Env>;
