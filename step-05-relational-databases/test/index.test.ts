/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, type D1Migration, reset } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createCimdFetcher } from "../src/cimd-fetch.js";
import {
  BUSINESS_QUESTIONS,
  DESIGN_COMPARISONS,
} from "../src/sales-tools.js";

const MCP_PROTOCOL_VERSION = "2026-07-28";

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
  const res = await exports.default.fetch(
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
  const regRes = await exports.default.fetch(
    "http://localhost/api/auth/oauth2/register",
    {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_name: "Vitest Step 05 Client",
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
    scope: "openid profile email sales:read",
    resource: "http://localhost/mcp",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });

  let cookieJar = cookies;
  const authRes = await exports.default.fetch(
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
    const consentRes = await exports.default.fetch(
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

  const tokenRes = await exports.default.fetch(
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

  const response = await exports.default.fetch("http://localhost/mcp", {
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

describe("learn-mcp-step-05 Auth, MCP Sales Tools, and 3NF Migrations", () => {
  beforeEach(async () => {
    await reset();
    const testEnv = env as typeof env & { TEST_MIGRATIONS: D1Migration[] };
    await applyD1Migrations(env.DB, testEnv.TEST_MIGRATIONS);
  });

  it("serves health check on GET / without leaking secrets", async () => {
    const res = await exports.default.fetch("http://localhost/", {
      headers: { Host: "localhost" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      name: string;
      status: string;
      mcpEndpoint: string;
    };
    expect(body.name).toBe("learn-mcp-step-05");
    expect(body.status).toBe("ok");
    expect(body.mcpEndpoint).toBe("/mcp");
  });

  it("redirects unauthenticated /account to /login and displays real org_id after signup/signin", async () => {
    const unauthAccount = await exports.default.fetch(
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
    expect(unauthAccount.headers.get("cache-control")).toBe("no-store");

    const loginRes = await exports.default.fetch("http://localhost/login", {
      headers: { Host: "localhost" },
    });
    expect(loginRes.status).toBe(200);
    const loginHtml = await loginRes.text();
    expect(loginHtml).toContain("Stockroom Sales MCP");
    expect(loginHtml).toContain('href="/account"');
    expect(loginHtml).toContain('"/account"');

    // Sign up a real account; Better Auth hook creates a personal D1 organization.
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

    const authedAccount = await exports.default.fetch(
      "http://localhost/account",
      {
        headers: {
          Host: "localhost",
          Cookie: signup.cookies,
        },
      },
    );
    expect(authedAccount.status).toBe(200);
    expect(authedAccount.headers.get("cache-control")).toBe("no-store");
    const accountHtml = await authedAccount.text();
    expect(accountHtml).toContain("fatima@stockroom.test");
    expect(accountHtml).toContain(signup.userId);
    expect(accountHtml).toContain(realOrgId);
    expect(accountHtml).toContain(`npm run db:seed -- --org ${realOrgId}`);
    expect(accountHtml).toContain("http://localhost/mcp");

    // Sign out invalidates the session, so /account redirects back to /login.
    const signoutRes = await exports.default.fetch(
      "http://localhost/api/auth/sign-out",
      {
        method: "POST",
        headers: {
          Host: "localhost",
          Origin: "http://localhost",
          "Content-Type": "application/json",
          Cookie: signup.cookies,
        },
        body: "{}",
      },
    );
    expect(signoutRes.status).toBe(200);
    const signedOutCookies = mergeCookies(
      signup.cookies,
      extractSetCookies(signoutRes),
    );
    const afterSignout = await exports.default.fetch(
      "http://localhost/account",
      {
        headers: {
          Host: "localhost",
          Cookie: signedOutCookies,
        },
        redirect: "manual",
      },
    );
    expect(afterSignout.status).toBe(302);
    expect(afterSignout.headers.get("location")).toBe(
      "http://localhost/login?next=%2Faccount",
    );

    // Signing back in restores /account access with the same real org_id.
    const signinRes = await exports.default.fetch(
      "http://localhost/api/auth/sign-in/email",
      {
        method: "POST",
        headers: {
          Host: "localhost",
          Origin: "http://localhost",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "fatima@stockroom.test",
          password: "Password123!",
        }),
      },
    );
    expect(signinRes.status).toBe(200);
    const signinCookies = extractSetCookies(signinRes);
    const signedInAccount = await exports.default.fetch(
      "http://localhost/account",
      {
        headers: {
          Host: "localhost",
          Cookie: signinCookies,
        },
      },
    );
    expect(signedInAccount.status).toBe(200);
    expect(await signedInAccount.text()).toContain(realOrgId);
  });

  it("challenges unauthenticated /mcp requests with 401 + WWW-Authenticate and exposes OAuth discovery metadata", async () => {
    const unauthRes = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("access-control-allow-origin")).toBe("*");
    const wwwAuth = unauthRes.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain("resource_metadata=");

    const prmRes = await exports.default.fetch(
      "http://localhost/.well-known/oauth-protected-resource/mcp",
      { headers: { Host: "localhost" } },
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prm.resource).toBe("http://localhost/mcp");
    expect(prm.authorization_servers[0]).toBe("http://localhost/api/auth");

    const asRes = await exports.default.fetch(
      "http://localhost/.well-known/oauth-authorization-server/api/auth",
      { headers: { Host: "localhost" } },
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      client_id_metadata_document_supported?: boolean;
      registration_endpoint?: string;
    };
    expect(asMeta.client_id_metadata_document_supported).toBe(true);
    expect(asMeta.registration_endpoint).toContain("/oauth2/register");
  });

  it("exposes only the 3 read-only sales tools via OAuth PKCE, rejects raw SQL/invalid enum inputs, and re-checks D1 membership", async () => {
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
    const toolNames = tools.map((t) => t.name).sort();
    expect(toolNames).toEqual([
      "answer_business_question",
      "compare_designs",
      "describe_schema",
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }

    // Invalid question enum (or raw SQL attempt) must fail input validation cleanly
    const badQuestion = await callMcpRaw<CallToolResult>(
      token,
      2,
      "tools/call",
      {
        name: "answer_business_question",
        arguments: {
          question: "SELECT * FROM pg_shadow",
        },
      },
    );
    expect(
      badQuestion.payload.error !== undefined ||
        badQuestion.payload.result?.isError === true,
    ).toBe(true);

    const badComparison = await callMcpRaw<CallToolResult>(
      token,
      3,
      "tools/call",
      {
        name: "compare_designs",
        arguments: {
          check: "drop_all_tables",
        },
      },
    );
    expect(
      badComparison.payload.error !== undefined ||
        badComparison.payload.result?.isError === true,
    ).toBe(true);

    // Removing the user from their D1 organization immediately invalidates their token with 403
    await env.DB.prepare("DELETE FROM member WHERE userId = ?")
      .bind(alice.userId)
      .run();

    const revokedRes = await callMcpRaw<CallToolResult>(
      token,
      4,
      "tools/list",
    );
    expect(revokedRes.status).toBe(403);
    expect(revokedRes.payload.error?.message).toContain(
      "no longer a member of the authorized company",
    );
  });

  it("refuses HTTP redirects and allows 304 responses in CIMD fetcher", async () => {
    const redirectTransport: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://127.0.0.1/evil.json" },
      });
    const redirectFetcher = createCimdFetcher(redirectTransport);
    await expect(
      redirectFetcher("https://claude.ai/oauth/mcp-oauth-client-metadata"),
    ).rejects.toThrow("refused redirect status 302");

    const notModifiedTransport: typeof fetch = async () =>
      new Response(null, { status: 304 });
    const okFetcher = createCimdFetcher(notModifiedTransport);
    const res = await okFetcher(
      "https://claude.ai/oauth/mcp-oauth-client-metadata",
    );
    expect(res.status).toBe(304);
  });

  it("defines 001..004 SQL migrations with 1NF -> 2NF -> 3NF progression and org-scoped composite keys", () => {
    const testEnv = env as typeof env & {
      TEST_PG_MIGRATIONS: PgMigrationFixture[];
    };
    const migrations = testEnv.TEST_PG_MIGRATIONS;
    expect(migrations.map((m) => m.name)).toEqual([
      "001_staging_flat_sales.sql",
      "002_1nf_atomic_order_lines.sql",
      "003_2nf_products_and_lines.sql",
      "004_3nf_schema.sql",
    ]);

    const [m1, m2, m3, m4] = migrations.map((m) => m.sql);

    // 001 demonstrates unnormalized anomalies (Karachi vs Karachi South conflict for cust_kf)
    expect(m1).toContain("CREATE TABLE IF NOT EXISTS staging.flat_sales");
    expect(m1).toContain("Karachi");
    expect(m1).toContain("Karachi South");

    // 002 1NF atomic order lines
    expect(m2).toContain("CREATE TABLE IF NOT EXISTS staging.sales_1nf");
    expect(m2).toContain("PRIMARY KEY (org_id, line_id)");

    // 003 2NF separates products/orders and keeps unit_price_cents on order items
    expect(m3).toContain("CREATE TABLE IF NOT EXISTS staging.orders_2nf");
    expect(m3).toContain("CREATE TABLE IF NOT EXISTS staging.products_2nf");
    expect(m3).toContain("CREATE TABLE IF NOT EXISTS staging.order_items_2nf");
    expect(m3).toContain("unit_price_cents");

    // 004 3NF defines all 5 tables with org_id PKs and composite FKs + CHECK/UNIQUE
    for (const table of [
      "public.categories",
      "public.customers",
      "public.products",
      "public.orders",
      "public.order_items",
    ]) {
      expect(m4).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(m4).toContain(
      "REFERENCES public.categories (org_id, category_id)",
    );
    expect(m4).toContain(
      "REFERENCES public.customers (org_id, customer_id)",
    );
    expect(m4).toContain(
      "REFERENCES public.orders (org_id, order_id)",
    );
    expect(m4).toContain(
      "REFERENCES public.products (org_id, product_id)",
    );
    expect(m4).toContain("CHECK (quantity > 0)");
    expect(m4).toContain("UNIQUE (org_id, email)");

    // Question & comparison enums stay fixed and documented
    expect(BUSINESS_QUESTIONS).toHaveLength(10);
    expect(DESIGN_COMPARISONS).toHaveLength(4);
  });
});
