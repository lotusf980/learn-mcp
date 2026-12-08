import { exports } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";

const MCP_PROTOCOL_VERSION = "2026-07-28";

interface JsonRpcSuccess<T> {
  jsonrpc: "2.0";
  id: number | string;
  result: T;
}

interface ToolsListResult {
  tools: Array<{
    name: string;
    description?: string;
  }>;
}

interface CallToolResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

async function callMcp<T>(
  id: number | string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<JsonRpcSuccess<T>> {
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
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcSuccess<T>;
  }

  return (await response.json()) as JsonRpcSuccess<T>;
}

describe("learn-mcp-step-01 remote MCP server", () => {
  it("returns health info on GET /", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(200);

    const payload = (await response.json()) as {
      name: string;
      status: string;
      mcpEndpoint: string;
    };
    expect(payload).toEqual({
      name: "learn-mcp-step-01",
      status: "ok",
      mcpEndpoint: "/mcp",
    });
  });

  it("lists both greet and get_time tools", async () => {
    const payload = await callMcp<ToolsListResult>(1, "tools/list");
    const toolNames = payload.result.tools.map((tool) => tool.name);

    expect(toolNames).toContain("greet");
    expect(toolNames).toContain("get_time");
  });

  it("calls get_time for UTC and Asia/Karachi, and returns a recoverable error for invalid timezone", async () => {
    const utcPayload = await callMcp<CallToolResult>(2, "tools/call", {
      name: "get_time",
      arguments: {},
    });
    expect(utcPayload.result.isError).toBeUndefined();
    expect(utcPayload.result.structuredContent).toMatchObject({
      timezone: "UTC",
    });

    const karachiPayload = await callMcp<CallToolResult>(3, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });
    expect(karachiPayload.result.isError).toBeUndefined();
    expect(karachiPayload.result.structuredContent).toMatchObject({
      timezone: "Asia/Karachi",
    });

    const invalidPayload = await callMcp<CallToolResult>(4, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Mars/Olympus" },
    });
    expect(invalidPayload.result.isError).toBe(true);
    expect(invalidPayload.result.content[0]?.text).toContain("Mars/Olympus");
  });

  it("handles 20 concurrent greet calls without mixing names across requests", async () => {
    const names = Array.from({ length: 20 }, (_, i) =>
      `Learner-${String(i + 1).padStart(2, "0")}`,
    );

    const responses = await Promise.all(
      names.map((name, index) =>
        callMcp<CallToolResult>(`req-${index + 1}`, "tools/call", {
          name: "greet",
          arguments: { name },
        }),
      ),
    );

    responses.forEach((payload, index) => {
      const expectedName = names[index];
      expect(payload.id).toBe(`req-${index + 1}`);
      expect(payload.result.isError).toBeUndefined();
      expect(payload.result.content[0]?.text).toContain(expectedName);
      expect(payload.result.structuredContent).toEqual({
        greeting: `Hello, ${expectedName}! Welcome to Stockroom's remote MCP server.`,
        name: expectedName,
      });

      for (const otherName of names) {
        if (otherName !== expectedName) {
          expect(payload.result.content[0]?.text).not.toContain(otherName);
        }
      }
    });
  });
});
