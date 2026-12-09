/// <reference types="@cloudflare/vitest-plugin/types" />
import { reset } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";

const MCP_PROTOCOL_VERSION = "2026-07-28";

interface JsonRpcResponse<T> {
  jsonrpc: "2.0";
  id: number | string;
  result?: T;
  error?: {
    code: number;
    message: string;
  };
}

interface ToolsListResult {
  tools: Array<{
    name: string;
    description?: string;
    annotations?: {
      title?: string;
      readOnlyHint?: boolean;
      destructiveHint?: boolean;
      idempotentHint?: boolean;
      openWorldHint?: boolean;
    };
  }>;
}

interface CallToolResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

async function callMcpRaw<T>(
  id: number | string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<JsonRpcResponse<T>> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      "Mcp-Method": method,
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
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

  if (response.status !== 200) {
    throw new Error(
      `Expected 200 from /mcp, got ${response.status}: ${await response.text()}`,
    );
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const bodyText = await response.text();
    const dataLine = bodyText
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`Expected SSE data line, got: ${bodyText}`);
    }
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse<T>;
  }

  return (await response.json()) as JsonRpcResponse<T>;
}

async function callMcp<T>(
  id: number | string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const payload = await callMcpRaw<T>(id, method, params);
  if (payload.error || payload.result === undefined) {
    throw new Error(
      `Unexpected JSON-RPC error for ${method}: ${JSON.stringify(payload.error)}`,
    );
  }
  return payload.result;
}

describe("learn-mcp-step-02 notes MCP server", () => {
  beforeEach(async () => {
    await reset();
  });

  it("returns health info on GET /", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      name: "learn-mcp-step-02",
      status: "ok",
      mcpEndpoint: "/mcp",
    });
  });

  it("exposes the four notes tools with correct safety annotations", async () => {
    const result = await callMcp<ToolsListResult>(1, "tools/list");
    const byName = new Map(result.tools.map((t) => [t.name, t]));

    expect(Array.from(byName.keys()).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);

    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("create_note")?.annotations?.destructiveHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("creates, lists, gets, and deletes a note in Workers KV", async () => {
    const created = await callMcp<CallToolResult>(10, "tools/call", {
      name: "create_note",
      arguments: {
        title: "Karachi Foods price list",
        body: "Called Ali at Karachi Foods; wants a price list on Friday.",
        category: "pricing",
        accountName: "Karachi Foods",
      },
    });
    expect(created.isError).toBeUndefined();

    const createdNote = created.structuredContent?.note as {
      id: string;
      title: string;
      body: string;
      category: string;
      accountName: string | null;
    };
    expect(createdNote.id).toMatch(/^note_/);
    expect(createdNote.category).toBe("pricing");
    expect(createdNote.accountName).toBe("Karachi Foods");

    const listed = await callMcp<CallToolResult>(11, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    const listedNotes = listed.structuredContent?.notes as Array<{
      id: string;
      title: string;
      body?: string;
    }>;
    expect(listedNotes).toHaveLength(1);
    expect(listedNotes[0]?.id).toBe(createdNote.id);
    expect(listedNotes[0]?.body).toBeUndefined();

    const fetched = await callMcp<CallToolResult>(12, "tools/call", {
      name: "get_note",
      arguments: { id: createdNote.id },
    });
    expect(fetched.isError).toBeUndefined();
    expect(fetched.structuredContent?.note).toMatchObject({
      id: createdNote.id,
      body: "Called Ali at Karachi Foods; wants a price list on Friday.",
    });

    const deleted = await callMcp<CallToolResult>(13, "tools/call", {
      name: "delete_note",
      arguments: { id: createdNote.id },
    });
    expect(deleted.isError).toBeUndefined();
    expect(deleted.structuredContent).toEqual({
      deletedId: createdNote.id,
      deletedTitle: "Karachi Foods price list",
    });

    const missingAfterDelete = await callMcp<CallToolResult>(14, "tools/call", {
      name: "get_note",
      arguments: { id: createdNote.id },
    });
    expect(missingAfterDelete.isError).toBe(true);
    expect(missingAfterDelete.content[0]?.text).toContain("list_notes");
  });

  it("paginates notes with cursors and filters by category", async () => {
    const inputs = [
      { title: "Note 1", body: "Body 1", category: "sales" },
      { title: "Note 2", body: "Body 2", category: "pricing" },
      { title: "Note 3", body: "Body 3", category: "sales" },
      { title: "Note 4", body: "Body 4", category: "pricing" },
      { title: "Note 5", body: "Body 5", category: "follow_up" },
    ];

    for (let i = 0; i < inputs.length; i += 1) {
      await callMcp<CallToolResult>(100 + i, "tools/call", {
        name: "create_note",
        arguments: inputs[i],
      });
    }

    const page1 = await callMcp<CallToolResult>(200, "tools/call", {
      name: "list_notes",
      arguments: { limit: 2 },
    });
    const page1Data = page1.structuredContent as {
      notes: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(page1Data.notes).toHaveLength(2);
    expect(page1Data.hasMore).toBe(true);
    expect(page1Data.nextCursor).toBeTruthy();

    const page2 = await callMcp<CallToolResult>(201, "tools/call", {
      name: "list_notes",
      arguments: { limit: 2, cursor: page1Data.nextCursor },
    });
    const page2Data = page2.structuredContent as {
      notes: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(page2Data.notes).toHaveLength(2);
    expect(page2Data.hasMore).toBe(true);

    const page3 = await callMcp<CallToolResult>(202, "tools/call", {
      name: "list_notes",
      arguments: { limit: 2, cursor: page2Data.nextCursor },
    });
    const page3Data = page3.structuredContent as {
      notes: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(page3Data.notes).toHaveLength(1);
    expect(page3Data.hasMore).toBe(false);
    expect(page3Data.nextCursor).toBeNull();

    const pricingOnly = await callMcp<CallToolResult>(203, "tools/call", {
      name: "list_notes",
      arguments: { category: "pricing", limit: 1 },
    });
    const pricingData = pricingOnly.structuredContent as {
      notes: Array<{ category: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(pricingData.notes).toHaveLength(1);
    expect(pricingData.notes[0]?.category).toBe("pricing");
    expect(pricingData.hasMore).toBe(true);
    expect(pricingData.nextCursor).toBe("offset:1");
  });

  it("returns recoverable errors for missing notes and rejects invalid inputs", async () => {
    const missingGet = await callMcp<CallToolResult>(300, "tools/call", {
      name: "get_note",
      arguments: { id: "note_missing123" },
    });
    expect(missingGet.isError).toBe(true);
    expect(missingGet.content[0]?.text).toContain("list_notes");

    const missingDelete = await callMcp<CallToolResult>(301, "tools/call", {
      name: "delete_note",
      arguments: { id: "note_missing123" },
    });
    expect(missingDelete.isError).toBe(true);
    expect(missingDelete.content[0]?.text).toContain("list_notes");

    const badCategory = await callMcpRaw<CallToolResult>(302, "tools/call", {
      name: "create_note",
      arguments: {
        title: "Bad category",
        body: "Should fail schema validation",
        category: "unknown_category",
      },
    });
    expect(badCategory.error ?? badCategory.result?.isError).toBeTruthy();
  });

  it("handles 20 concurrent create_note requests without mixing data", async () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      title: `Account-${String(i + 1).padStart(2, "0")}`,
      body: `Follow-up details for account ${i + 1}`,
      category: "follow_up" as const,
      accountName: `Customer-${i + 1}`,
    }));

    const responses = await Promise.all(
      items.map((item, idx) =>
        callMcp<CallToolResult>(`concurrent-${idx + 1}`, "tools/call", {
          name: "create_note",
          arguments: item,
        }),
      ),
    );

    const ids = new Set<string>();
    responses.forEach((res, idx) => {
      const note = res.structuredContent?.note as {
        id: string;
        title: string;
        body: string;
        accountName: string;
      };
      expect(note.title).toBe(items[idx]?.title);
      expect(note.body).toBe(items[idx]?.body);
      expect(note.accountName).toBe(items[idx]?.accountName);
      ids.add(note.id);
    });
    expect(ids.size).toBe(20);

    const listed = await callMcp<CallToolResult>(400, "tools/call", {
      name: "list_notes",
      arguments: { limit: 50 },
    });
    const notes = listed.structuredContent?.notes as Array<{ id: string }>;
    expect(notes).toHaveLength(20);
  });
});
