/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, type D1Migration, reset } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createCimdFetcher } from "../src/cimd-fetch.js";
import { normalizeDatabaseUrl } from "../src/db.js";
import {
  checkBusinessQueriesForOrgFilter,
  checkSalesToolsBoundaries,
  extractTemplateSqlStatements,
} from "../src/query-guard.js";
import {
  BUSINESS_QUESTIONS,
  DESIGN_COMPARISONS,
} from "../src/sales-tools.js";

const MCP_PROTOCOL_VERSION = "2026-07-28";

function workerFetch(
  input: RequestInfo | URL,
  init?: RequestInit<RequestInitCfProperties>,
): Promise<Response> {
  if (!exports.default) {
    throw new Error("Worker default export is not available in test env.");
  }
  return exports.default.fetch(input, init);
}

interface PgMigrationFixture {
  name: string;
  sql: string;
}

interface CallToolResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface JsonRpcResponse<T> {
  jsonrpc: "2.0";
  id?: number | string;
  result?: T;
  error?: { code: number; message: string };
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const random = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64UrlEncode(random);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return {
    verifier,
    challenge: base64UrlEncode(new Uint8Array(digest)),
  };
}

function extractSetCookies(response: Response): string {
  const cookies = response.headers.getSetCookie?.() ?? [];
  if (cookies.length > 0) {
    return cookies
      .map((part) => part.split(";")[0]?.trim())
      .filter(Boolean)
      .join("; ");
  }
  const header = response.headers.get("set-cookie");
  if (!header) return "";
  return header
    .split(/,(?=\s*[^;,\s]+=[^;,\s]+)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

function mergeCookies(existing: string, incoming: string): string {
  const map = new Map<string, string>();
  for (const source of [existing, incoming]) {
    for (const pair of source.split(";")) {
      const trimmed = pair.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf("=");
      if (eq > 0) {
        map.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
      }
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function signUpAndGetCookies(input: {
  name: string;
  email: string;
  password: string;
}): Promise<{ userId: string; cookies: string }> {
  const res = await workerFetch(
    "http://localhost/api/auth/sign-up/email",
    {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
  expect(res.status).toBe(200);
  const cookies = extractSetCookies(res);
  const body = (await res.json()) as { user: { id: string } };
  return { userId: body.user.id, cookies };
}

async function issueMcpAccessToken(cookies: string): Promise<string> {
  const redirectUri = "https://claude.ai/api/mcp/auth_callback";
  const regRes = await workerFetch(
    "http://localhost/api/auth/oauth2/register",
    {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_name: "Vitest Step 06 Client",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    },
  );
  if (!regRes.ok) {
    throw new Error(
      `DCR registration failed (${regRes.status}): ${await regRes.text()}`,
    );
  }
  const client = (await regRes.json()) as { client_id: string };

  const { verifier, challenge } = await pkcePair();
  const state = crypto.randomUUID();

  const authParams = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirectUri,
    scope: "openid profile email sales:read sales:write",
    resource: "http://localhost/mcp",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });

  let cookieJar = cookies;
  const authRes = await workerFetch(
    `http://localhost/api/auth/oauth2/authorize?${authParams.toString()}`,
    {
      method: "GET",
      headers: {
        Host: "localhost",
        Cookie: cookieJar,
      },
      redirect: "manual",
    },
  );
  cookieJar = mergeCookies(cookieJar, extractSetCookies(authRes));

  let location = authRes.headers.get("location");
  expect(location).toBeTruthy();

  if (location!.includes("/consent")) {
    const consentUrl = new URL(location!, "http://localhost");
    const consentRes = await workerFetch(
      "http://localhost/api/auth/oauth2/consent",
      {
        method: "POST",
        headers: {
          Host: "localhost",
          Origin: "http://localhost",
          "Content-Type": "application/json",
          Cookie: cookieJar,
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: consentUrl.search.slice(1),
        }),
      },
    );
    if (!consentRes.ok) {
      throw new Error(
        `Consent failed (${consentRes.status}): ${await consentRes.text()}`,
      );
    }
    const consentData = (await consentRes.json()) as {
      url?: string;
      uri?: string;
    };
    location = consentData.url ?? consentData.uri ?? null;
  }

  expect(location).toBeTruthy();
  const callbackUrl = new URL(location!);
  const code = callbackUrl.searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenRes = await workerFetch(
    "http://localhost/api/auth/oauth2/token",
    {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code!,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: "http://localhost/mcp",
      }).toString(),
    },
  );
  if (!tokenRes.ok) {
    throw new Error(
      `Token exchange failed (${tokenRes.status}): ${await tokenRes.text()}`,
    );
  }
  const tokens = (await tokenRes.json()) as { access_token: string };
  expect(tokens.access_token).toBeTruthy();
  return tokens.access_token;
}

async function callMcpRaw<T>(
  token: string,
  id: number | string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; payload: JsonRpcResponse<T> }> {
  const mcpName =
    typeof params.name === "string"
      ? params.name
      : typeof params.uri === "string"
        ? params.uri
        : undefined;

  const response = await workerFetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      "Mcp-Method": method,
      ...(mcpName ? { "Mcp-Name": mcpName } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: MCP_PROTOCOL_VERSION,
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const bodyText = await response.text();
    const dataLine = bodyText
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`Expected SSE data line, got: ${bodyText}`);
    }
    return {
      status: response.status,
      payload: JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse<T>,
    };
  }

  return {
    status: response.status,
    payload: (await response.json()) as JsonRpcResponse<T>,
  };
}

describe("learn-mcp-step-06 Hyperdrive, Production Sales Tools & Forced RLS", () => {
  beforeEach(async () => {
    await reset();
    const testEnv = env as typeof env & { TEST_MIGRATIONS: D1Migration[] };
    await applyD1Migrations(env.DB, testEnv.TEST_MIGRATIONS);
  });

  it("serves health check on GET / with hyperdrive binding status", async () => {
    const res = await workerFetch("http://localhost/", {
      headers: { Host: "localhost" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      name: string;
      status: string;
      mcpEndpoint: string;
      hyperdriveBound: boolean;
    };
    expect(body.name).toBe("learn-mcp-step-06");
    expect(body.status).toBe("ok");
    expect(body.mcpEndpoint).toBe("/mcp");
    expect(body.hyperdriveBound).toBe(true);
  });

  it("redirects unauthenticated /account to /login and displays real org_id after signup/signin", async () => {
    const unauthAccount = await workerFetch(
      "http://localhost/account",
      {
        headers: { Host: "localhost" },
        redirect: "manual",
      },
    );
    expect(unauthAccount.status).toBe(302);
    expect(unauthAccount.headers.get("location")).toBe(
      "http://localhost/login?next=%2Faccount",
    );

    const signup = await signUpAndGetCookies({
      name: "Fatima Ali",
      email: "fatima@stockroom.test",
      password: "Password123!",
    });
    const memberRow = await env.DB.prepare(
      "SELECT organizationId FROM member WHERE userId = ? LIMIT 1",
    )
      .bind(signup.userId)
      .first<{ organizationId: string }>();
    expect(memberRow?.organizationId).toBeTruthy();
    const realOrgId = memberRow!.organizationId;

    const authedAccount = await workerFetch(
      "http://localhost/account",
      {
        headers: {
          Host: "localhost",
          Cookie: signup.cookies,
        },
      },
    );
    expect(authedAccount.status).toBe(200);
    const html = await authedAccount.text();
    expect(html).toContain(realOrgId);
    expect(html).toContain(`npm run db:seed -- --org ${realOrgId}`);
  });

  it("challenges unauthenticated /mcp requests and serves OAuth discovery with sales:read + sales:write", async () => {
    const unauthRes = await workerFetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(unauthRes.headers.get("www-authenticate")).toContain("resource_metadata=");

    const asRes = await workerFetch(
      "http://localhost/.well-known/oauth-authorization-server/api/auth",
      { headers: { Host: "localhost" } },
    );
    expect(asRes.status).toBe(200);
    const meta = (await asRes.json()) as { scopes_supported?: string[] };
    expect(meta.scopes_supported).toContain("sales:read");
    expect(meta.scopes_supported).toContain("sales:write");
  });

  it("exposes all 6 production tools with accurate annotations, validates inputs strictly, and re-checks D1 membership", async () => {
    const alice = await signUpAndGetCookies({
      name: "Alice Admin",
      email: "alice@stockroom.test",
      password: "Password123!",
    });
    const token = await issueMcpAccessToken(alice.cookies);

    const listRes = await callMcpRaw<{
      tools: Array<{
        name: string;
        annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
      }>;
    }>(token, 1, "tools/list");
    expect(listRes.status).toBe(200);

    const tools = listRes.payload.result?.tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "create_order",
      "describe_schema",
      "get_sales_summary",
      "list_orders",
    ]);

    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const roTool of [
      "describe_schema",
      "answer_business_question",
      "compare_designs",
      "list_orders",
      "get_sales_summary",
    ]) {
      expect(byName.get(roTool)?.annotations?.readOnlyHint).toBe(true);
      expect(byName.get(roTool)?.annotations?.destructiveHint).toBe(false);
    }
    expect(byName.get("create_order")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("create_order")?.annotations?.destructiveHint).toBe(false);

    // Tight Zod validation catches malformed dates, excessive limits, and empty orders
    const badList = await callMcpRaw<CallToolResult>(token, 2, "tools/call", {
      name: "list_orders",
      arguments: { dateFrom: "not-a-date", limit: 500 },
    });
    expect(
      badList.payload.error !== undefined ||
        badList.payload.result?.isError === true,
    ).toBe(true);

    const badCreate = await callMcpRaw<CallToolResult>(token, 3, "tools/call", {
      name: "create_order",
      arguments: {
        customerId: "cust_kf",
        items: [{ productId: "prod_oil", quantity: 0 }],
      },
    });
    expect(
      badCreate.payload.error !== undefined ||
        badCreate.payload.result?.isError === true,
    ).toBe(true);

    // Duplicate productId in create_order fails cleanly before opening DB connection
    const dupLine = await callMcpRaw<CallToolResult>(token, 4, "tools/call", {
      name: "create_order",
      arguments: {
        customerId: "cust_kf",
        items: [
          { productId: "prod_oil", quantity: 2 },
          { productId: "prod_oil", quantity: 3 },
        ],
      },
    });
    expect(dupLine.payload.result?.isError).toBe(true);
    expect(dupLine.payload.result?.content[0]?.text).toContain("Duplicate productId");

    // Removing the user from D1 revokes access immediately with 403
    await env.DB.prepare("DELETE FROM member WHERE userId = ?")
      .bind(alice.userId)
      .run();
    const revoked = await callMcpRaw<CallToolResult>(token, 5, "tools/list");
    expect(revoked.status).toBe(403);
  });

  it("refuses HTTP redirects in CIMD fetcher and normalizes database URLs safely", async () => {
    const redirectFetcher = createCimdFetcher(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://127.0.0.1/evil.json" },
        }),
    );
    await expect(
      redirectFetcher("https://claude.ai/oauth/mcp-oauth-client-metadata"),
    ).rejects.toThrow("refused redirect status 302");

    expect(
      normalizeDatabaseUrl("'postgresql://user:pass@ep-test.neon.tech/neondb?sslmode=require'"),
    ).toBe("postgresql://user:pass@ep-test.neon.tech/neondb?sslmode=require");
    expect(
      normalizeDatabaseUrl("psql 'postgresql://user:pass@ep-test.neon.tech/neondb'"),
    ).toBe("postgresql://user:pass@ep-test.neon.tech/neondb");
  });

  it("defines 005 RLS + NOBYPASSRLS role migration and passes static query-guard checks (catching planted Bug #3)", () => {
    const testEnv = env as typeof env & {
      TEST_PG_MIGRATIONS: PgMigrationFixture[];
      TEST_SALES_TOOLS_SOURCE: string;
    };

    expect(testEnv.TEST_PG_MIGRATIONS.map((m) => m.name)).toEqual([
      "001_staging_flat_sales.sql",
      "002_1nf_atomic_order_lines.sql",
      "003_2nf_products_and_lines.sql",
      "004_3nf_schema.sql",
      "005_connector_role_and_rls.sql",
    ]);

    const m5 = testEnv.TEST_PG_MIGRATIONS[4]!.sql;
    expect(m5).toContain("CREATE ROLE stockroom_connector");
    expect(m5).toContain("NOBYPASSRLS");
    expect(m5).toContain("ENABLE ROW LEVEL SECURITY");
    expect(m5).toContain("FORCE ROW LEVEL SECURITY");
    expect(m5).toContain("USING (org_id = current_setting(''app.tenant_id'', true))");
    expect(m5).toContain("WITH CHECK (org_id = current_setting(''app.tenant_id'', true))");
    expect(m5).toContain("REVOKE TRUNCATE ON TABLE");
    expect(m5).toContain("REVOKE CREATE ON SCHEMA public");

    // Architectural boundary: sales-tools must use forTenant(), never raw pg.Client
    const boundaries = checkSalesToolsBoundaries(testEnv.TEST_SALES_TOOLS_SOURCE);
    expect(boundaries.usesDirectPgClient).toBe(false);
    expect(boundaries.callsForTenant).toBe(true);

    // Every SQL statement touching business tables in sales-tools must explicitly filter org_id
    const statements = extractTemplateSqlStatements(testEnv.TEST_SALES_TOOLS_SOURCE);
    expect(statements.length).toBeGreaterThanOrEqual(15);
    const guardResult = checkBusinessQueriesForOrgFilter(statements);
    expect(guardResult.missingOrgFilter).toEqual([]);

    // Proof that Bug #3 (a business query omitting org_id in WHERE) is caught by query guard
    const plantedBugResult = checkBusinessQueriesForOrgFilter([
      "SELECT order_id, status FROM public.orders ORDER BY order_date DESC LIMIT 10",
    ]);
    expect(plantedBugResult.missingOrgFilter).toHaveLength(1);

    expect(BUSINESS_QUESTIONS).toHaveLength(10);
    expect(DESIGN_COMPARISONS).toHaveLength(4);
  });
});
