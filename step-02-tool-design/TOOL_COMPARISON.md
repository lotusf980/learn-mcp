# Good vs. Bad MCP Tool Design Comparison

This compares the production notes toolset in [`src/index.ts`](src/index.ts) (`list_notes`, `get_note`, `create_note`, `delete_note`) with the deliberately poorly designed `do_note` tool in [`src/bad-tool-example.ts`](src/bad-tool-example.ts).

| Dimension | Bad Design (`do_note`) | Good Design (`list_notes`, `get_note`, `create_note`, `delete_note`) | Why Good Design Wins |
| --- | --- | --- | --- |
| **Tool naming & granularity** | One overloaded tool named `do_note` with an `action` string | Four focused tools: `list_notes`, `get_note`, `create_note`, `delete_note` | Models and on-demand tool search match user words like "list", "create", or "delete" directly to the right tool. |
| **Descriptions** | Missing description and missing `.describe()` on parameters | Clear description stating what each tool does, returns, and does *not* do, plus `.describe()` on every field | Descriptions are prompts for the model; disambiguation stops `list_notes` and `get_note` from being confused. |
| **Input schemas** | Loose `action: z.string().optional()` and untyped `data` record | Tight Zod 4 schemas: `category` enum, `limit` int `1..50`, `id` regex, trimmed `min`/`max` bounds | Invalid or oversized inputs fail immediately with clear schema validation errors before hitting storage. |
| **Output shape** | Bare `"ok"` / `"done"` strings with no IDs or `outputSchema` | `outputSchema` + `structuredContent` alongside a short human-readable summary and created IDs | Hosts, UIs, and follow-up calls get reliable typed fields while the model still gets readable text. |
| **Annotations** | None (host assumes worst case for everything) | `readOnlyHint: true` on `list_notes` and `get_note`; `destructiveHint: true` on `delete_note` | Hosts can auto-allow safe reads while prompting the user before permanently deleting a note. |
| **Error handling** | Throws `new Error("ERR_404")` | Returns `{ isError: true, content: [...] }` telling the model the ID was missing and to call `list_notes` | Recoverable errors tell the model what went wrong and what tool to call next instead of breaking the flow. |
| **State & runtime** | Module-level `Map` in Worker memory | Shared Cloudflare Workers KV (`NOTES` binding) | Any Worker isolate across Cloudflare's edge can read and update the same notes. |
