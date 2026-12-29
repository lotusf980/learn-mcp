import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { normalizeDatabaseUrl, resolveCliDatabaseUrl } from "./env.ts";

export async function runMigrations(
  databaseUrl: string,
  migrationsDir: string,
): Promise<string[]> {
  const normalizedUrl = normalizeDatabaseUrl(databaseUrl);
  const client = new Client({ connectionString: normalizedUrl });
  client.on("error", (err) => {
    console.error("Postgres migration client error:", err.message);
  });

  await client.connect();
  const appliedNow: string[] = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const existingResult = await client.query<{ filename: string }>(
      "SELECT filename FROM public.schema_migrations",
    );
    const alreadyApplied = new Set(
      existingResult.rows.map((row) => row.filename),
    );

    const files = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .sort();

    for (const filename of files) {
      if (alreadyApplied.has(filename)) {
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, filename), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (filename) VALUES ($1)",
          [filename],
        );
        await client.query("COMMIT");
        appliedNow.push(filename);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error(
          `Migration ${filename} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return appliedNow;
  } finally {
    await client.end().catch(() => {});
  }
}

const isCliEntry =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isCliEntry) {
  const stepDir = path.resolve(import.meta.dirname, "..");
  const useProd = process.argv.includes("--prod");
  const envKey = useProd ? "NEON_PROD_DATABASE_URL" : "DATABASE_URL";
  const databaseUrl = resolveCliDatabaseUrl(stepDir, envKey);

  if (!databaseUrl) {
    console.error(
      `Missing ${envKey}. Set it in your environment or step-06-neon-production/.dev.vars.`,
    );
    process.exit(1);
  }

  const migrationsDir = path.join(stepDir, "db", "migrations");
  runMigrations(databaseUrl, migrationsDir)
    .then((applied) => {
      if (applied.length === 0) {
        console.log("All Neon migrations are already applied.");
      } else {
        console.log("Applied migrations:", applied.join(", "));
      }
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
