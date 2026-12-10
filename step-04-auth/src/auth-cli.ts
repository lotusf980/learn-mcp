import { betterAuth } from "better-auth";
import { DatabaseSync } from "node:sqlite";
import { createBetterAuthPlugins } from "./auth.js";

/**
 * Static Better Auth config used exclusively by `npx auth generate` to emit
 * the D1 SQLite migration for all configured plugins (`jwt`, `organization`,
 * `mcp`, `cimd`). Never imported by the Worker runtime.
 */
export const auth = betterAuth({
  baseURL: "http://localhost:8787",
  secret: "cli-schema-generation-placeholder-secret-32chars",
  database: new DatabaseSync(":memory:"),
  emailAndPassword: {
    enabled: true,
  },
  plugins: createBetterAuthPlugins({
    resource: "http://localhost:8787/mcp",
    resolveOrgId: async () => "org_placeholder",
  }),
});
