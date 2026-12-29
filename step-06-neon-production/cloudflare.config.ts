import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-06",
    compatibilityDate: "2026-12-15",
    entrypoint: "./src/index.ts",
    env: {
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-06.lotusf980-learnmcp.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
      DB: bindings.d1({
        name: "learn-mcp-step-06-auth",
        id: "d78a81c1-4511-4597-b95f-947b89fe215b",
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "edd036e9db8f4cf6bbce9e921680c7d6",
        dev: {
          connectionString:
            process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??
            process.env.DATABASE_URL ??
            "postgresql://stockroom_connector:dev@localhost:5432/step06_dev",
        },
      }),
    },
  },
});
