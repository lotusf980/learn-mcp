import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const greetInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name must not be empty.")
    .max(100, "Name must be 100 characters or fewer.")
    .describe("The name of the person to greet."),
});

const greetOutputSchema = z.object({
  greeting: z.string(),
  name: z.string(),
});

const getTimeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "Timezone must not be empty when provided.")
    .max(64, "Timezone must be 64 characters or fewer.")
    .optional()
    .describe(
      "Optional IANA timezone identifier, such as 'UTC', 'Asia/Karachi', or 'America/New_York'. Defaults to 'UTC'.",
    ),
});

const getTimeOutputSchema = z.object({
  timezone: z.string(),
  iso: z.string(),
  formatted: z.string(),
});

/**
 * Builds a fresh stateless McpServer for each incoming request so concurrent
 * calls in the same Worker isolate never share server or request state.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly personalized greeting for a person by name. Use this when the user asks to greet someone or say hello.",
      inputSchema: greetInputSchema,
      outputSchema: greetOutputSchema,
      annotations: {
        title: "Greet User",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's remote MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting, name },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Get the current date and time in an optional IANA timezone (defaults to UTC). Use this when the user asks what time it is or requests the current time in a city or timezone.",
      inputSchema: getTimeInputSchema,
      outputSchema: getTimeOutputSchema,
      annotations: {
        title: "Get Current Time",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const resolvedTimezone = timezone ?? "UTC";
      const now = new Date();

      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: resolvedTimezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // Return a recoverable tool error so the model can retry with a valid IANA zone.
        return {
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${resolvedTimezone}". Try a valid identifier such as "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
          isError: true,
        };
      }

      const result = {
        timezone: resolvedTimezone,
        iso: now.toISOString(),
        formatted,
      };

      return {
        content: [
          {
            type: "text",
            text: `Current time in ${resolvedTimezone}: ${formatted} (${result.iso})`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  return server;
}

// Create the handler once at module scope; it holds no request state and invokes
// createServer() to allocate an isolated McpServer instance per request.
const mcpHandler = createMcpHandler(createServer);

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({
        name: "learn-mcp-step-01",
        status: "ok",
        mcpEndpoint: "/mcp",
      });
    }

    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
