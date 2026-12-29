import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import fs from "node:fs";
import path from "node:path";

export default defineConfig(async () => {
  const migrationsPath = path.join(import.meta.dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);

  const pgMigrationsPath = path.join(import.meta.dirname, "db", "migrations");
  const pgFiles = fs
    .readdirSync(pgMigrationsPath)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const pgMigrations = pgFiles.map((name) => ({
    name,
    sql: fs.readFileSync(path.join(pgMigrationsPath, name), "utf8"),
  }));

  const salesToolsSource = fs.readFileSync(
    path.join(import.meta.dirname, "src", "sales-tools.ts"),
    "utf8",
  );

  return {
    test: {
      deps: {
        optimizer: {
          ssr: {
            enabled: true,
            include: ["pg"],
            rolldownOptions: {
              external: [
                /^node:/,
                /^cloudflare:/,
                "assert",
                "buffer",
                "crypto",
                "dns",
                "events",
                "fs",
                "net",
                "os",
                "path",
                "pg-native",
                "process",
                "stream",
                "string_decoder",
                "tls",
                "url",
                "util",
                "util/types",
              ],
            },
          },
        },
      },
    },
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          bindings: {
            BETTER_AUTH_SECRET:
              "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            TEST_MIGRATIONS: migrations,
            TEST_PG_MIGRATIONS: pgMigrations,
            TEST_SALES_TOOLS_SOURCE: salesToolsSource,
          },
        },
      }),
    ],
  };
});
