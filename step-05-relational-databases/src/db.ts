import { Client } from "pg";

/**
 * Strips accidental shell quotes or a copied `psql '...'` prefix around a
 * Postgres connection string and validates that it parses to a real host
 * (never printing credentials in error messages).
 */
export function normalizeDatabaseUrl(rawValue: string): string {
  let value = rawValue.trim();

  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }

  if (/^psql\s+/i.test(value)) {
    value = value.replace(/^psql\s+/i, "").trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1).trim();
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(
      "DATABASE_URL is not a valid postgres:// or postgresql:// URL. Copy the raw URI from Neon without quotes or a 'psql' prefix.",
    );
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      `DATABASE_URL has unsupported protocol '${parsed.protocol}'. Expected 'postgresql:' or 'postgres:'.`,
    );
  }

  if (!parsed.hostname || parsed.hostname === "base") {
    throw new Error(
      `DATABASE_URL resolved to invalid hostname '${parsed.hostname || "(empty)"}'. Remove any surrounding quotes and use the Neon connection URI.`,
    );
  }

  return value;
}

/**
 * Opens a short-lived `pg.Client` against Neon Postgres for one Worker request,
 * attaches an `error` listener so a dropped socket logs cleanly instead of
 * crashing the isolate as an unhandled error, and closes the client in `finally`.
 */
export async function withPgClient<T>(
  databaseUrl: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({
    connectionString: normalizeDatabaseUrl(databaseUrl),
  });

  client.on("error", (err) => {
    console.error("Postgres client error:", err);
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}
