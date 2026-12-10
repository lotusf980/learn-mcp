/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, type D1Migration, reset } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createCimdFetcher } from "../src/cimd-fetch.js";

const MCP_PROTOCOL_VERSION = "2026-07-28";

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
        client_name: "Vitest MCP Client",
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
    scope: "openid profile email notes:read notes:write",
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

describe("learn-mcp-step-04 Better Auth + D1 + per-user isolation", () => {
  beforeEach(async () => {
    await reset();
    const testEnv = env as typeof env & { TEST_MIGRATIONS: D1Migration[] };
    await applyD1Migrations(env.DB, testEnv.TEST_MIGRATIONS);
  });

  it("challenges unauthenticated /mcp requests with 401 + WWW-Authenticate and serves OAuth discovery metadata", async () => {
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

  it("isolates notes per user & company, enforces admin role on list_company_members, and re-checks membership per request", async () => {
    const alice = await signUpAndGetCookies({
      name: "Alice Admin",
      email: "alice@stockroom.test",
      password: "Password123!",
    });
    const bob = await signUpAndGetCookies({
      name: "Bob Member",
      email: "bob@stockroom.test",
      password: "Password123!",
    });

    // Look up Alice's personal company and add Bob to it with role 'member'.
    const aliceMember = await env.DB.prepare(
      "SELECT organizationId FROM member WHERE userId = ? LIMIT 1",
    )
      .bind(alice.userId)
      .first<{ organizationId: string }>();
    expect(aliceMember?.organizationId).toBeTruthy();
    const sharedOrgId = aliceMember!.organizationId;

    // Switch Bob into Alice's company as a regular 'member' so we test
    // user isolation even within the same company, as well as admin/member roles.
    await env.DB.prepare("DELETE FROM member WHERE userId = ?")
      .bind(bob.userId)
      .run();
    await env.DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(
        `mem_${crypto.randomUUID().slice(0, 8)}`,
        sharedOrgId,
        bob.userId,
        "member",
        new Date().toISOString(),
      )
      .run();
    await env.DB.prepare(
      "UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
    )
      .bind(sharedOrgId, bob.userId)
      .run();

    const aliceToken = await issueMcpAccessToken(alice.cookies);
    const bobToken = await issueMcpAccessToken(bob.cookies);

    // Alice creates a private note.
    const aliceCreate = await callMcpRaw<CallToolResult>(
      aliceToken,
      1,
      "tools/call",
      {
        name: "create_note",
        arguments: {
          title: "Alice VIP Deal",
          body: "Confidential discount for Lahore Foods.",
          category: "pricing",
          accountName: "Lahore Foods",
        },
      },
    );
    expect(aliceCreate.status).toBe(200);
    const aliceNoteId = (
      aliceCreate.payload.result?.structuredContent?.note as { id: string }
    ).id;

    // Bob lists notes -> sees empty list (cannot see Alice's note).
    const bobList = await callMcpRaw<CallToolResult>(bobToken, 2, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(bobList.status).toBe(200);
    expect(bobList.payload.result?.structuredContent?.notes).toEqual([]);

    // Bob tries to read Alice's note by exact ID -> denied / not found.
    const bobGetAlice = await callMcpRaw<CallToolResult>(
      bobToken,
      3,
      "tools/call",
      {
        name: "get_note",
        arguments: { id: aliceNoteId },
      },
    );
    expect(bobGetAlice.payload.result?.isError).toBe(true);

    // Bob tries to read Alice's note resource URI -> not found.
    const bobReadResource = await callMcpRaw<unknown>(
      bobToken,
      4,
      "resources/read",
      { uri: `note://${aliceNoteId}` },
    );
    expect(bobReadResource.payload.error?.code).toBe(-32602);

    // Alice (admin) calls list_company_members -> succeeds and returns both members.
    const aliceMembers = await callMcpRaw<CallToolResult>(
      aliceToken,
      5,
      "tools/call",
      {
        name: "list_company_members",
        arguments: {},
      },
    );
    expect(aliceMembers.payload.result?.isError).toBeUndefined();
    const memberList = aliceMembers.payload.result?.structuredContent?.members as
      | Array<{ email: string; role: string }>
      | undefined;
    expect(memberList).toHaveLength(2);
    expect(memberList).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          email: "alice@stockroom.test",
          role: "admin",
        }),
        expect.objectContaining({
          email: "bob@stockroom.test",
          role: "member",
        }),
      ]),
    );

    // Bob (member) calls list_company_members -> clear 403-style error.
    const bobMembers = await callMcpRaw<CallToolResult>(
      bobToken,
      6,
      "tools/call",
      {
        name: "list_company_members",
        arguments: {},
      },
    );
    expect(bobMembers.payload.result?.isError).toBe(true);
    expect(bobMembers.payload.result?.content[0]?.text).toContain("403");

    // Remove Bob from the company in D1 -> his existing token is immediately rejected with 403.
    await env.DB.prepare("DELETE FROM member WHERE userId = ?")
      .bind(bob.userId)
      .run();

    const revokedRes = await callMcpRaw<CallToolResult>(
      bobToken,
      7,
      "tools/call",
      {
        name: "list_notes",
        arguments: {},
      },
    );
    expect(revokedRes.status).toBe(403);
  });

  it("CIMD fetcher refuses 301/302/303/307/308 redirects, lets 304 pass through, and blocks non-HTTPS or loopback URLs", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const fetcher = createCimdFetcher(
        async () =>
          new Response(null, {
            status,
            headers: { Location: "https://evil.example/client.json" },
          }),
      );
      await expect(
        fetcher("https://chatgpt.com/oauth/client.json"),
      ).rejects.toThrow(/refused redirect/i);
    }

    const notModifiedFetcher = createCimdFetcher(async (_input, init) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 304,
        headers: { ETag: '"v1"' },
      });
    });

    const res304 = await notModifiedFetcher(
      "https://chatgpt.com/oauth/client.json",
      {
        headers: { "If-None-Match": '"v1"' },
      },
    );
    expect(res304.status).toBe(304);

    const safeFetcher = createCimdFetcher(async () => new Response("{}"));
    await expect(
      safeFetcher("http://chatgpt.com/oauth/client.json"),
    ).rejects.toThrow();
    await expect(
      safeFetcher("https://127.0.0.1/client.json"),
    ).rejects.toThrow();
  });

  it("completes the browser /login -> oauth_query -> /consent -> /mcp flow", async () => {
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const regRes = await exports.default.fetch(
      "http://localhost/api/auth/oauth2/register",
      {
        method: "POST",
        headers: { Host: "localhost", "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Browser Flow Client",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      },
    );
    expect(regRes.status).toBe(201);
    const client = (await regRes.json()) as { client_id: string };
    const { verifier, challenge } = await pkcePair();

    const authParams = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: "openid profile email notes:read notes:write",
      resource: "http://localhost/mcp",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "browser-state",
    });

    const unauthAuthRes = await exports.default.fetch(
      `http://localhost/api/auth/oauth2/authorize?${authParams.toString()}`,
      { headers: { Host: "localhost" }, redirect: "manual" },
    );
    expect(unauthAuthRes.status).toBe(302);
    const loginLocation = unauthAuthRes.headers.get("location")!;
    expect(loginLocation).toContain("/login?");
    const oauthQuery = new URL(loginLocation, "http://localhost").search.slice(1);

    const signUpRes = await exports.default.fetch(
      "http://localhost/api/auth/sign-up/email",
      {
        method: "POST",
        headers: {
          Host: "localhost",
          Origin: "http://localhost",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Browser User",
          email: "browser@stockroom.test",
          password: "Password123!",
          oauth_query: oauthQuery,
        }),
      },
    );
    expect(signUpRes.status).toBe(200);
    let cookies = extractSetCookies(signUpRes);
    const signUpData = (await signUpRes.json()) as { url?: string };
    expect(signUpData.url).toContain("/consent?");

    const consentPageRes = await exports.default.fetch(
      `http://localhost${signUpData.url}`,
      { headers: { Host: "localhost", Cookie: cookies } },
    );
    expect(consentPageRes.status).toBe(200);
    expect(await consentPageRes.text()).toContain("Authorize MCP Client");
    cookies = mergeCookies(cookies, extractSetCookies(consentPageRes));

    const consentQuery = new URL(signUpData.url!, "http://localhost").search.slice(1);
    const consentSubmit = await exports.default.fetch(
      "http://localhost/api/auth/oauth2/consent",
      {
        method: "POST",
        headers: {
          Host: "localhost",
          Origin: "http://localhost",
          "Content-Type": "application/json",
          Cookie: cookies,
        },
        body: JSON.stringify({ accept: true, oauth_query: consentQuery }),
      },
    );
    expect(consentSubmit.status).toBe(200);
    const consentData = (await consentSubmit.json()) as { url?: string };
    const code = new URL(consentData.url!).searchParams.get("code");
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
    expect(tokenRes.status).toBe(200);
    const { access_token } = (await tokenRes.json()) as { access_token: string };
    const listRes = await callMcpRaw<CallToolResult>(
      access_token,
      1,
      "tools/call",
      { name: "list_notes", arguments: {} },
    );
    expect(listRes.status).toBe(200);
  });
});
