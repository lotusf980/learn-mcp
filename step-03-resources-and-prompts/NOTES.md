Live MCP URL: https://learn-mcp-step-03.lotusf980-learnmcp.workers.dev/mcp

# Step 03 — Resources and Prompts: The Other Two MCP Primitives

## What Was Built

- Kept all four Step 02 tools (`list_notes`, `get_note`, `create_note`, `delete_note`) backed by Workers KV (`NOTES` binding), so every note stays reachable through tools.
- Added an MCP **Resource template** (`note://{id}` via `ResourceTemplate`) in [`src/index.ts`](src/index.ts):
  - `resources/templates/list` advertises `note://{id}`.
  - `resources/list` returns every saved note as a `note://<id>` resource using KV metadata.
  - `resources/read` returns the full note formatted as `text/plain`, and throws `ResourceNotFoundError` (`-32602`) when a note ID is invalid or missing.
- Added **list-changed notifications**: `create_note` and `delete_note` call `mcpHandler.notify.resourcesChanged()` so any client subscribed via `subscriptions/listen` receives `notifications/resources/list_changed`.
- Added one MCP **Prompt** (`summarize_notes`) with an optional `tag` string argument, instructing the model to inspect attached `note://{id}` resources as well as `list_notes` / `get_note`.

## Why `resourcesChanged()` Only Reaches Clients on the Same Handler (and Why That Is Fine Here)

`createMcpHandler` uses an in-memory `InMemoryServerEventBus` inside that single Worker isolate. When `create_note` or `delete_note` runs, `mcpHandler.notify.resourcesChanged()` publishes `notifications/resources/list_changed` only to `subscriptions/listen` listeners on that same handler instance—it does not broadcast across separate Cloudflare Worker isolates. Furthermore, in Cloudflare's `workerd` runtime, two separate HTTP requests have isolated I/O contexts (`Cannot perform I/O on behalf of a different request` if Request B writes directly to Request A's SSE `ReadableStream` controller). That is fine for this step because `subscriptions/listen` still advertises and acknowledges `resourcesListChanged: true`, stateless clients always refresh cleanly via `resources/list`, and cross-request / cross-isolate event delivery is handled properly with Durable Objects and Events in Step 15.

## Watch `notifications/resources/list_changed` Locally with Two `curl` Commands

Start the dev server in terminal 1:

```bash
npm run dev
```

**Terminal 2 — Hold a `subscriptions/listen` SSE stream open:**

```bash
curl -N http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: subscriptions/listen" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "subscriptions/listen",
    "params": {
      "notifications": { "resourcesListChanged": true },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
      }
    }
  }'
```

**Terminal 3 — Create a note while the stream is open:**

```bash
curl -s http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: tools/call" \
  -H "Mcp-Name: create_note" \
  -d '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/call",
    "params": {
      "name": "create_note",
      "arguments": {
        "title": "Karachi Foods quote",
        "body": "Ali wants updated bulk oil pricing by Friday.",
        "category": "pricing",
        "accountName": "Karachi Foods"
      },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
      }
    }
  }'
```

Terminal 2 first receives `notifications/subscriptions/acknowledged` and then immediately receives `notifications/resources/list_changed`.

## Why MCP Prompts Are Rarely Used Today vs. Skills Over MCP (Step 10)

| Aspect | MCP Prompts (`prompts/get`) | Skills Over MCP (`skill://`, Step 10) |
| --- | --- | --- |
| **Who picks it** | **User-controlled:** a human selects it from a host slash menu or prompt picker. | **Model-controlled (progressive discovery):** the model sees concise skill metadata and loads the full skill only when the task needs it. |
| **When it loads** | Only when a user explicitly clicks or invokes the prompt at the start of a turn. | Dynamically during any conversation, without the user remembering a command name. |
| **Cross-client support** | Many AI apps hide or only partially surface MCP prompts (and string-only args feel rigid). | Works anywhere the server exposes resources/tools and lets the model follow rich multi-step domain workflows. |

## Tool, Resource, or Prompt? Server Review

| Feature | Primitive | Who Controls It | Why It Belongs Here (Should Anything Move?) |
| --- | --- | --- | --- |
| `create_note` | Tool | Model | Has side effects (writes to KV) and needs validated parameters. Keep as a tool. |
| `delete_note` | Tool | Model | Destructive side effect (`destructiveHint: true`); hosts must be able to prompt for confirmation. Keep as a tool. |
| `list_notes` | Tool | Model | Supports model-driven pagination (`limit`, `cursor`) and `category` filtering, plus keeps data reachable in clients that hide resources. Keep as a tool. |
| `get_note` | Tool | Model | Lets the model fetch a note body on demand when the user did not manually attach a resource. Keep as a tool alongside `note://{id}`. |
| `note://{id}` (`account_note`) | Resource template | App / User | Read-only data at a stable URI that a rep can intentionally attach to a chat without spending a tool call. Keep as a resource. |
| `summarize_notes` | Prompt | User | A repeatable one-click review workflow; fine for this step's learning goal, and in Step 10 reusable operational procedures move to a `skill://` skill so the model can load them automatically across clients. |

## How to Run, Test, and Deploy

Run all commands inside `step-03-resources-and-prompts/`:

1. **Type-check and run tests** (Workers runtime via `@cloudflare/vitest-plugin`):
   ```bash
   npm run typecheck
   npm test
   ```
2. **Create the Step 03 KV namespace on Cloudflare** (configured in `wrangler.jsonc` with ID `5a2475f3642e4ec48026849d1a37f72f`):
   ```bash
   npx wrangler kv namespace create learn-mcp-step-03-notes
   ```
3. **Deploy to Cloudflare**:
   ```bash
   npm run deploy
   ```
4. **Verified in clients & MCP Inspector**:
   - **claude.ai (`claude.png`, `claude chat.png`):** Connected `https://learn-mcp-step-03.lotusf980-learnmcp.workers.dev/mcp` as a custom connector (`Lotusf980-learnmcp MCP`). Claude correctly categorized `get_note` and `list_notes` as read-only tools and `create_note` and `delete_note` as write/delete tools, created `"My Learning"` (`note_40df9ba200f3`), and returned its resource URI `note://note_40df9ba200f3`.
   - **ChatGPT (`chatgpt.png`, `chatgpt chat.png`):** Connected as a custom MCP server and successfully created `"My Learning"` (`note_944c81d8f158`) and summarized notes via the notes tools.
   - **Client support note (ChatGPT):** ChatGPT exposed the four notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) and noted in chat that `summarize_notes` was not exposed directly in its UI, so it fell back to the tools to read and summarize the notes.
   - **MCP Inspector (`Mcp inspector.png`):** Verified `resources/templates/list` (`Templates (1)`), `resources/list` (`URIs (2)`), and `resources/read` on `note://note_944c81d8f158`, returning the full `text/plain` note with the untrusted-data notice.

## Practice Questions (Optional, Ungraded)

<!-- Answer on your own before opening the answers in README.md, e.g.: -->
<!-- Practice: 1-D, 2-A, 3-B, 4-C, 5-D, 6-A, 7-B, 8-C, 9-D, 10-B -->

## Reflection

- **Learned:** <!-- 

I learned how to create and deploy an MCP server, configure it, and connect it with an MCP client. -->
- **Hard:** <!-- Configuring the MCP server and understanding the connection settings was the most challenging part. -->
- **Next on my own:** <!-- I want to practice creating more MCP tools and prompts and connecting them with different AI applications. -->
