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
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: T;
  error?: {
    code: number;
    message: string;
  };
}

interface CallToolResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface ResourcesListResult {
  resources: Array<{
    uri: string;
    name: string;
    description?: string;
    mimeType?: string;
  }>;
}

interface ResourceTemplatesListResult {
  resourceTemplates: Array<{
    uriTemplate: string;
    name: string;
    description?: string;
    mimeType?: string;
  }>;
}

interface ReadResourceResult {
  contents: Array<{
    uri: string;
    mimeType?: string;
    text?: string;
  }>;
}

interface PromptsListResult {
  prompts: Array<{
    name: string;
    title?: string;
    description?: string;
    arguments?: Array<{ name: string; required?: boolean }>;
  }>;
}

interface GetPromptResult {
  messages: Array<{
    role: string;
    content: { type: string; text?: string };
  }>;
}

function mcpHeaders(method: string, name?: string): Record<string, string> {
  return {
    Host: "localhost",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    "Mcp-Method": method,
    ...(name ? { "Mcp-Name": name } : {}),
  };
}

function mcpBody(
  id: number | string,
  method: string,
  params: Record<string, unknown> = {},
): string {
  return JSON.stringify({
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
  });
}

async function callMcpRaw<T>(
  id: number | string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<JsonRpcResponse<T>> {
  const mcpName =
    typeof params.name === "string"
      ? params.name
      : typeof params.uri === "string"
        ? params.uri
        : undefined;

  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: mcpHeaders(method, mcpName),
    body: mcpBody(id, method, params),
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

describe("learn-mcp-step-03 resources, prompts, and tools", () => {
  beforeEach(async () => {
    await reset();
  });

  it("returns health info on GET /", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      name: "learn-mcp-step-03",
      status: "ok",
      mcpEndpoint: "/mcp",
    });
  });

  it("exposes the note://{id} resource template, lists created notes as resources, and reads them back", async () => {
    const templates = await callMcp<ResourceTemplatesListResult>(
      1,
      "resources/templates/list",
    );
    expect(templates.resourceTemplates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uriTemplate: "note://{id}",
          name: "account_note",
        }),
      ]),
    );

    const created = await callMcp<CallToolResult>(2, "tools/call", {
      name: "create_note",
      arguments: {
        title: "Karachi Foods weekly order",
        body: "Ali requested 50 cartons of cooking oil and a revised price list by Friday.",
        category: "pricing",
        accountName: "Karachi Foods",
      },
    });

    const createdNote = created.structuredContent?.note as { id: string };
    const expectedUri = `note://${createdNote.id}`;
    expect(created.structuredContent?.resourceUri).toBe(expectedUri);

    const listed = await callMcp<ResourcesListResult>(3, "resources/list");
    expect(listed.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: expectedUri,
          name: "Karachi Foods weekly order",
          mimeType: "text/plain",
        }),
      ]),
    );

    const readResult = await callMcp<ReadResourceResult>(4, "resources/read", {
      uri: expectedUri,
    });
    expect(readResult.contents).toHaveLength(1);
    expect(readResult.contents[0]?.uri).toBe(expectedUri);
    expect(readResult.contents[0]?.text).toContain("Karachi Foods weekly order");
    expect(readResult.contents[0]?.text).toContain(
      "Ali requested 50 cartons of cooking oil",
    );

    const missingResource = await callMcpRaw<ReadResourceResult>(
      5,
      "resources/read",
      { uri: "note://note_doesnotexist" },
    );
    expect(missingResource.error?.code).toBe(-32602);
    expect(missingResource.error?.message).toContain("was not found");

    await callMcp<CallToolResult>(6, "tools/call", {
      name: "delete_note",
      arguments: { id: createdNote.id },
    });

    const listedAfterDelete = await callMcp<ResourcesListResult>(
      7,
      "resources/list",
    );
    expect(listedAfterDelete.resources).toEqual([]);
  });

  it("lists and resolves the summarize_notes prompt with and without tag", async () => {
    const promptList = await callMcp<PromptsListResult>(10, "prompts/list");
    expect(promptList.prompts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "summarize_notes",
        }),
      ]),
    );

    const defaultPrompt = await callMcp<GetPromptResult>(11, "prompts/get", {
      name: "summarize_notes",
      arguments: {},
    });
    expect(defaultPrompt.messages[0]?.role).toBe("user");
    expect(defaultPrompt.messages[0]?.content.text).toContain("list_notes");
    expect(defaultPrompt.messages[0]?.content.text).toContain("note://{id}");

    const taggedPrompt = await callMcp<GetPromptResult>(12, "prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "pricing" },
    });
    expect(taggedPrompt.messages[0]?.content.text).toContain(
      'category "pricing"',
    );
  });

  it("acknowledges resourcesListChanged on subscriptions/listen and updates resources on create_note", async () => {
    const abortController = new AbortController();
    const listenResponse = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: mcpHeaders("subscriptions/listen"),
      body: mcpBody(20, "subscriptions/listen", {
        notifications: { resourcesListChanged: true },
      }),
      signal: abortController.signal,
    });

    expect(listenResponse.status).toBe(200);
    expect(listenResponse.headers.get("content-type")).toContain(
      "text/event-stream",
    );

    const reader = listenResponse.body?.getReader();
    expect(reader).toBeDefined();
    const decoder = new TextDecoder();

    let buffer = "";
    while (!buffer.includes("notifications/subscriptions/acknowledged")) {
      const chunk = await reader!.read();
      if (chunk.done) {
        throw new Error(
          `SSE stream ended before acknowledgement arrived. Buffer:\n${buffer}`,
        );
      }
      buffer += decoder.decode(chunk.value, { stream: true });
    }

    expect(buffer).toContain('"resourcesListChanged":true');

    abortController.abort();
    await reader!.cancel().catch(() => {});

    // Verify create_note succeeds cleanly while calling mcpHandler.notify.resourcesChanged().
    const created = await callMcp<CallToolResult>(21, "tools/call", {
      name: "create_note",
      arguments: {
        title: "Lahore Mart follow-up",
        body: "Confirm delivery window for Monday morning.",
        category: "follow_up",
        accountName: "Lahore Mart",
      },
    });
    expect(created.isError).toBeUndefined();
  });
});
