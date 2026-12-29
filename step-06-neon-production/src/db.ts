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
      "Database URL is not a valid postgres:// or postgresql:// URI.",
    );
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      `Database URL has unsupported protocol '${parsed.protocol}'. Expected 'postgresql:' or 'postgres:'.`,
    );
  }

  if (!parsed.hostname || parsed.hostname === "base") {
    throw new Error(
      `Database URL resolved to invalid hostname '${parsed.hostname || "(empty)"}'.`,
    );
  }

  return value;
}

export interface DatabaseBinding {
  hyperdrive?: { connectionString: string };
  databaseUrl?: string;
}

export interface TenantDbContext {
  orgId: string;
}

function resolveConnectionString(binding: DatabaseBinding): string {
  if (binding.hyperdrive?.connectionString) {
    return binding.hyperdrive.connectionString;
  }
  if (binding.databaseUrl) {
    return normalizeDatabaseUrl(binding.databaseUrl);
  }
  throw new Error(
    "Neither HYPERDRIVE binding nor DATABASE_URL is configured.",
  );
}

/**
 * Single transaction-scoped Postgres gateway for all MCP tools.
 * Opens a fresh Client over the Hyperdrive pooled socket, starts a transaction,
 * binds `app.tenant_id` for this transaction only (`set_config(..., $1, true)`),
 * executes `fn`, and commits (or rolls back on error).
 */
export async function forTenant<T>(
  tenantCtx: TenantDbContext,
  binding: DatabaseBinding,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  if (!tenantCtx.orgId?.trim()) {
    throw new Error("Missing verified organization context for database access.");
  }

  const client = new Client({
    connectionString: resolveConnectionString(binding),
  });

  client.on("error", (err: unknown) => {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: unknown }).code ?? "unknown")
        : "unknown";
    console.error(`Postgres client socket error (code=${code})`);
  });

  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      tenantCtx.orgId,
    ]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}
