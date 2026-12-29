import { betterAuth } from "better-auth";
import { DatabaseSync } from "node:sqlite";
import { createBetterAuthPlugins } from "./auth.js";

/**
 * Static Better Auth config used exclusively by `npx auth generate`.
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
