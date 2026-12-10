Live MCP URL: https://learn-mcp-step-04.lotusf980-learnmcp.workers.dev/mcp
Project Defence Video URL: <paste-unlisted-youtube-or-loom-link-here>

> Step 04 ends Milestone 1, so it requires a recorded project defence (up to 5 minutes; see `SUBMITTING.md` section 10) alongside `claude.png` and `chatgpt.png` before tagging `step-04-done`.

# Step 04 — Adding Authorization with Better Auth and D1

## What Was Built

- **OAuth 2.1 + OIDC Authorization Server inside the Worker** using Better Auth (`better-auth`, `@better-auth/mcp`, `@better-auth/cimd`, `jwt()`, and `organization({ creatorRole: "admin" })`) backed by **Cloudflare D1** (`DB` binding, via `kysely-d1` and `@better-auth/kysely-adapter`).
- **OAuth discovery & auth endpoints:**
  - `/.well-known/oauth-protected-resource/mcp` (RFC 9728)
  - `/.well-known/oauth-authorization-server` and `/.well-known/oauth-authorization-server/api/auth` (RFC 8414)
  - `/.well-known/openid-configuration`
  - `/login` and `/consent` HTML pages for browser sign-up/sign-in, company workspace selection, and OAuth consent
  - `/api/auth/*` (Better Auth session, OAuth authorize/token/consent/register, JWKS, organizations)
- **Protected `/mcp` endpoint:** Uses `requireMcpAuth` to verify JWT signature, issuer, audience (`<baseURL>/mcp`), `azp`, and expiry, returning `401` with `WWW-Authenticate: Bearer resource_metadata="..."` when unauthenticated.
- **Per-user & per-company isolation:**
  - Every new user automatically gets a personal company in D1 with role `"admin"`.
  - `customAccessTokenClaims` embeds `org_id` into the verified access token based on the company authorized at consent.
  - On every `/mcp` call, the Worker re-queries D1's `member` table for `(organizationId, userId)` so removals or role demotions take effect immediately.
  - All KV note keys use `org:<orgId>:user:<userId>:note:<noteId>` (never from tool input).
- **Admin-only `list_company_members` tool:** Returns company members for `admin` callers and a clear 403-style error (`isError: true`) for `member` callers.

## Client Registration (CIMD vs. DCR)

- **Preferred (CIMD):** `@better-auth/cimd` with `metadataProfile: "mcp-2026-07-28"` supports clients whose `client_id` is an HTTPS metadata URL—such as ChatGPT (`https://chatgpt.com/oauth/client.json`) and Claude's CIMD flow.
- **Fallback (DCR):** `allowDynamicClientRegistration: true` keeps `/api/auth/oauth2/register` enabled as the backward-compatible fallback allowed by the spec for clients that use Dynamic Client Registration.

## Security Review

- **Token verification:** `requireMcpAuth` checks cryptographic signature against JWKS, issuer, exact audience (`<baseURL>/mcp`), and expiry; no token passthrough occurs.
- **CIMD fetcher (`src/cimd-fetch.ts`):** Enforces HTTPS-only public hosts (`validateClientIdUrl`), disables automatic redirects (`redirect: "manual"`), explicitly rejects `301`, `302`, `303`, `307`, and `308`, and passes `304 Not Modified` through so `@better-auth/cimd` can revalidate cached documents with `If-None-Match`.
- **Secrets & config:** `BETTER_AUTH_SECRET` lives only in `.dev.vars` locally (git-ignored) and Wrangler secrets in production; `.dev.vars.example` holds placeholders only.
- **Tenant & role enforcement:** `orgId` and `userId` come strictly from the verified JWT + D1 membership check on every call, never from tool arguments.

## How to Run, Set Up Cloudflare Resources, and Deploy

Run all commands inside `step-04-auth/`:

1. **Type-check and run tests** (local D1 migrations + Vitest in Workers runtime):
   ```bash
   npm run typecheck
   npm test
   ```
2. **Created Step 04 KV namespace and D1 database on Cloudflare** (configured in `wrangler.jsonc` with KV ID `2a49b6a44dcc4956bad935f4d9a381e0` and D1 `learn-mcp-step-04-auth` ID `445e3b3d-f123-402c-9dec-e790e5d9fe83`):
   ```bash
   npx wrangler kv namespace create learn-mcp-step-04-notes
   npx wrangler d1 create learn-mcp-step-04-auth
   ```
3. **Applied the D1 migration remotely**:
   ```bash
   npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote
   ```
4. **Set the production auth secret**:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" | npx wrangler secret put BETTER_AUTH_SECRET
   ```
5. **Deployed to Cloudflare**:
   ```bash
   npm run deploy
   ```

## Verified Live in Claude & ChatGPT

- **Claude (`claude.png`, `claude chat.png`):** Connected `https://learn-mcp-step-04.lotusf980-learnmcp.workers.dev/mcp` as a custom connector (`Sign-in required`), completed the Better Auth `/login` + `/consent` OAuth flow via CIMD, created the personal company workspace (`org_d87553fc386a`) with `admin` role, and verified `list_company_members`.
- **ChatGPT (`chatgpt.png`, `chatgpt chat.png`):** Connected `https://learn-mcp-step-04.lotusf980-learnmcp.workers.dev/mcp` as a custom MCP app, signed in via OAuth, and verified `list_company_members` returning the signed-in admin member.

## Reflection

- **Learned:** How Better Auth (`@better-auth/mcp`, `@better-auth/cimd`, `jwt()`, and `organization()`) turns a Cloudflare Worker into an OAuth 2.1 authorization server and protected resource backed by D1, and why `orgId` and `userId` must come strictly from the verified token while membership/role is re-checked in D1 on every request.
- **Hard:** Getting the browser OAuth flow and CORS headers right (`oauth_query` on `/login`, `Access-Control-Allow-Origin` on `401` challenges and `/api/auth/*`), plus diagnosing an ISP QUIC/TLS `ERR_CONNECTION_RESET` on `*.workers.dev` when opening `/login` directly in the browser.
- **Next on my own:** Study relational database design, SQL, and normal forms (1NF–3NF) with Neon serverless Postgres before starting Step 05.
