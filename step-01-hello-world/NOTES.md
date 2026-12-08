Live MCP URL: https://learn-mcp-step-01.lotusf980-learnmcp.workers.dev/mcp

> Replace `<your-subdomain>` above with the exact `workers.dev` URL printed by `npm run deploy` before committing and tagging `step-01-done`.

# Step 01 — Hello World: Remote MCP Server

## What Was Built

- **Stateless remote MCP server** on Cloudflare Workers exposing `/mcp` via `createMcpHandler` (`agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server`), plus a `GET /` health check endpoint.
- **`greet` tool**: Takes a required `name` string (trimmed, 1–100 chars) and returns a friendly personalized greeting in both text and `structuredContent`.
- **`get_time` tool**: Takes an optional IANA `timezone` string (defaults to `"UTC"`), returns the formatted date/time and ISO timestamp, and returns a recoverable `isError: true` result if an invalid timezone is given.
- **Stateless per-request `McpServer` factory**: `createMcpHandler` is created once at module level, while `createServer()` builds a fresh `McpServer` and registers tools for each request so concurrent calls in the same Worker isolate never share request state.

## Why `McpServer` Is Created Inside the Factory (Not at Module Scope)

Cloudflare Workers reuse a single isolate across many concurrent requests. If one `McpServer` instance were created at module level, concurrent requests would share the same server/transport instance and risk leaking or mixing request state (or failing `assertNotServing` because the transport is already attached to another request). Building a fresh `McpServer` inside `createServer()` guarantees every request is isolated.

## How to Run, Test, and Deploy

Run all commands inside `step-01-hello-world/`:

1. **Install dependencies** (already done if `node_modules/` is present):
   ```bash
   npm install
   ```
2. **Type-check** (generates `worker-configuration.d.ts` and runs TypeScript 7 with `noEmit`):
   ```bash
   npm run typecheck
   ```
3. **Run automated tests** (Vitest inside the Workers runtime via `@cloudflare/vitest-plugin`, including 20 concurrent `greet` calls):
   ```bash
   npm test
   ```
4. **Run locally and inspect with MCP Inspector**:
   ```bash
   npm run dev
   ```
   In a second terminal, launch the MCP Inspector against `http://localhost:8787/mcp`:
   ```bash
   npx @modelcontextprotocol/inspector
   ```
   Choose **Streamable HTTP**, enter `http://localhost:8787/mcp`, click **Connect**, list tools, and test `greet` and `get_time`.
5. **Log in to Cloudflare and deploy**:
   ```bash
   npx wrangler login
   npm run deploy
   ```
   Your live MCP URL will be `https://learn-mcp-step-01.<your-subdomain>.workers.dev/mcp`.

## Practice Questions (Optional, Ungraded)

<!-- Answer on your own before opening the answers in README.md, e.g.: -->
<!-- Practice: 1 B, 2 D, 3 A, ... -->

## Reflection

- **Learned:** <!--  I learned how to build and deploy a remote MCP server with Cloudflare Workers. -->
- **Hard:** <!--  Connecting and testing the MCP server with AI clients was challenging. -->
- **Next on my own:** <!--  I want to learn how to build more advanced MCP tools and connect them with AI agents -->
