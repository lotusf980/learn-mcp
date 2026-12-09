import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed MCP tool kept solely for the Step 02 comparison
 * in TOOL_COMPARISON.md. This module is NOT registered in src/index.ts.
 *
 * Anti-patterns demonstrated:
 * 1. Vague tool name (`do_note`) that hides whether it reads, writes, or deletes.
 * 2. No description or parameter descriptions for the model to rely on.
 * 3. Loose schema (`z.string()` action + untyped payload) instead of separate
 *    tools with tight enums, string bounds, and structured outputs.
 * 4. Module-level `Map` instead of Workers KV, so notes vanish across isolates.
 * 5. Missing annotations (`readOnlyHint` / `destructiveHint`), so the host
 *    cannot distinguish safe reads from permanent deletes.
 * 6. Throws an opaque exception on missing notes instead of returning a
 *    recoverable `isError: true` message telling the model what to do next.
 */
const inMemoryNotes = new Map<string, Record<string, unknown>>();

export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    "do_note",
    {
      inputSchema: z.object({
        action: z.string().optional(),
        id: z.string().optional(),
        data: z.record(z.string(), z.unknown()).optional(),
      }),
    },
    async ({ action, id, data }) => {
      if (action === "get") {
        const note = id ? inMemoryNotes.get(id) : undefined;
        if (!note) {
          throw new Error("ERR_404");
        }
        return {
          content: [{ type: "text", text: JSON.stringify(note) }],
        };
      }

      if (action === "save" && id && data) {
        inMemoryNotes.set(id, data);
        return {
          content: [{ type: "text", text: "ok" }],
        };
      }

      return {
        content: [{ type: "text", text: "done" }],
      };
    },
  );
}
