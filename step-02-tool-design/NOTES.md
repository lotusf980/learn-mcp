Live MCP URL: https://learn-mcp-step-02.lotusf980-learnmcp.workers.dev/mcp

> Replace `<your-subdomain>` above with the exact `workers.dev` URL printed by `npm run deploy` before committing and tagging `step-02-done`.

# Step 02 — Designing Good Tools

## What Was Built

- Refactored the Step 01 server into Stockroom's account-notes remote MCP server (`learn-mcp-step-02`) backed by Cloudflare Workers KV (`NOTES` binding):
  - `list_notes` (`readOnlyHint: true`): Returns paginated note summaries (`id`, `title`, `category`, `accountName`, `createdAt`) with cursor support and optional `category` filter, without dumping full note bodies into the model's context.
  - `get_note` (`readOnlyHint: true`): Fetches one full note by `id`, or returns a recoverable `isError: true` error telling the model to call `list_notes`.
  - `create_note` (`readOnlyHint: false`, `destructiveHint: false`): Validates `title`, `body`, `category` enum (`sales`, `follow_up`, `pricing`, `support`, `general`), and optional `accountName`, saves the note in KV, and returns the generated ID.
  - `delete_note` (`readOnlyHint: false`, `destructiveHint: true`): Deletes a note by `id` from KV, or returns a recoverable `isError: true` message if the ID does not exist.
- Kept [`src/bad-tool-example.ts`](src/bad-tool-example.ts) (not registered in the live server) and [`TOOL_COMPARISON.md`](TOOL_COMPARISON.md) to compare the overloaded `do_note` anti-pattern against the four-tool design.

## Why Workers KV Instead of Worker Memory, and How Hosts Use Annotations

- **Why memory fails online:** Cloudflare runs multiple Worker isolates across regions and recycles idle isolates. A `Map` in module memory only lives inside one isolate, so a note created on one request can disappear on the next request handled by another copy. Workers KV (`NOTES`) stores notes outside the isolate so every copy reads the same shared store (with eventual consistency up to ~60 seconds, which fits notes).
- **How Claude and ChatGPT use annotations:** `readOnlyHint: true` tells the host a tool (`list_notes`, `get_note`) only reads data and is safe to auto-allow or run with minimal friction, while `destructiveHint: true` tells the host (`delete_note`) that the action permanently removes data so the client can show a confirmation prompt before calling it.

## How to Run, Test, and Deploy

Run all commands inside `step-02-tool-design/`:

1. **Type-check and run tests** (in the Workers runtime via `@cloudflare/vitest-plugin`):
   ```bash
   npm run typecheck
   npm test
   ```
2. **Create the real Workers KV namespace on Cloudflare** (after `npx wrangler login`):
   ```bash
   npx wrangler kv namespace create learn-mcp-step-02-notes
   ```
   Copy the printed `id` into `step-02-tool-design/wrangler.jsonc` under `kv_namespaces[0].id` (replacing `00000000000000000000000000000000`).
3. **Run locally and inspect with MCP Inspector**:
   ```bash
   npm run dev
   ```
   In a second terminal: `npx @modelcontextprotocol/inspector`, connect via **Streamable HTTP** to `http://localhost:8787/mcp`, and test all four tools.
4. **Deploy to Cloudflare**:
   ```bash
   npm run deploy
   ```
   Your live MCP URL will be `https://learn-mcp-step-02.<your-subdomain>.workers.dev/mcp`.

## Five Realistic Prompts to Test Tool Selection in Claude and ChatGPT

Try these without naming any tool:

1. **Should call `create_note`:** *"Save an account note for Karachi Foods: called Ali today, and he wants a revised price list by Friday."*
2. **Should call `list_notes`:** *"Show me all the pricing notes we have saved so far."*
3. **Should call `get_note`:** *"Open the full details of that Karachi Foods note so I can read everything Ali asked for."*
4. **Should call `list_notes` then `get_note`:** *"Did anyone leave a follow-up note for a customer recently? Check the summaries first, then read the latest one."*
5. **Should call `delete_note`:** *"Remove that Karachi Foods test note—we don't need it anymore."*

If a client skips a tool during on-demand tool search, check its **name** and the **first 5–8 words of its description**—make sure they use plain user words like `"save"`, `"create"`, `"list"`, `"show"`, `"open"`, `"read"`, or `"delete"` / `"remove"`.

## Practice Questions (Optional, Ungraded)

<!-- Answer on your own before opening the answers in README.md, e.g.: -->
<!-- Practice:  1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D -->

## Reflection

- **Learned:** <!-- How to design MCP tools with clear descriptions, structured outputs, and Cloudflare KV storage. -->
- **Hard:** <!-- Configuring the real Cloudflare KV namespace and connecting it with the Worker.-->
- **Next on my own:** <!--  Build more useful MCP tools and improve their error handling -->
