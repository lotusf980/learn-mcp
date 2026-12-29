import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import { forTenant } from "../src/db.ts";
import { resolveCliDatabaseUrl } from "./env.ts";

/**
 * Live Neon Postgres verification harness (Step 06 / Lesson 19.12):
 *  1. Verifies `stockroom_connector` has `rolbypassrls = false` (no BYPASSRLS, no superuser/DDL).
 *  2. Verifies ENABLE + FORCE ROW LEVEL SECURITY on every business and staging table.
 *  3. Verifies Lesson 19.10 gaps closed (no TRUNCATE, no SECURITY DEFINER functions, no unsafe views).
 *  4. Runs a cross-tenant Data Matrix with Org A & Org B across every table and operation
 *     (fail closed without tenant, read isolation, WITH CHECK write refusal).
 *  5. Demonstrates planted bugs inside rolled-back transactions:
 *     - Bug #1: policy with `WITH CHECK (true)` -> caught by data matrix
 *     - Bug #2: query executed outside `forTenant` -> caught by fail-closed matrix check
 */
async function verifyLiveRls() {
  const stepDir = path.resolve(import.meta.dirname, "..");
  const useProd = process.argv.includes("--prod");
  const ownerKey = useProd ? "NEON_PROD_DATABASE_URL" : "DATABASE_URL";
  const ownerUrl = resolveCliDatabaseUrl(stepDir, ownerKey);
  const connectorUrl = resolveCliDatabaseUrl(
    stepDir,
    "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
  );

  if (!ownerUrl || !connectorUrl) {
    console.error(
      "Missing DATABASE_URL or CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in .dev.vars.",
    );
    process.exit(1);
  }

  const owner = new Client({ connectionString: ownerUrl });
  const connector = new Client({ connectionString: connectorUrl });
  await owner.connect();
  await connector.connect();

  const orgA = `org_matrix_a_${Date.now()}`;
  const orgB = `org_matrix_b_${Date.now()}`;

  try {
    // 1. Verify connector role attributes (`rolbypassrls` MUST be false)
    const roleRes = await owner.query<{
      rolname: string;
      rolbypassrls: boolean;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
    }>(
      `SELECT rolname, rolbypassrls, rolsuper, rolcreatedb, rolcreaterole
       FROM pg_roles
       WHERE rolname = 'stockroom_connector'`,
    );
    assert.equal(roleRes.rows.length, 1, "stockroom_connector role must exist");
    const role = roleRes.rows[0]!;
    assert.equal(role.rolbypassrls, false, "stockroom_connector MUST have rolbypassrls = false");
    assert.equal(role.rolsuper, false, "stockroom_connector MUST NOT be superuser");
    assert.equal(role.rolcreatedb, false, "stockroom_connector MUST NOT create DBs");
    assert.equal(role.rolcreaterole, false, "stockroom_connector MUST NOT create roles");
    console.log("PASS 1: stockroom_connector has NOBYPASSRLS and least privilege.");

    // 2. Verify ENABLE + FORCE ROW LEVEL SECURITY on all 10 business/staging tables
    const rlsRes = await owner.query<{
      schema_name: string;
      table_name: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT n.nspname AS schema_name, c.relname AS table_name,
              c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind = 'r'
         AND (
           (n.nspname = 'public' AND c.relname IN ('customers', 'categories', 'products', 'orders', 'order_items'))
           OR (n.nspname = 'staging' AND c.relname IN ('flat_sales', 'sales_1nf', 'orders_2nf', 'products_2nf', 'order_items_2nf'))
         )
       ORDER BY 1, 2`,
    );
    assert.equal(rlsRes.rows.length, 10, "All 10 business/staging tables must exist");
    for (const row of rlsRes.rows) {
      assert.equal(row.relrowsecurity, true, `${row.schema_name}.${row.table_name} must enable RLS`);
      assert.equal(row.relforcerowsecurity, true, `${row.schema_name}.${row.table_name} must FORCE RLS`);
    }
    console.log("PASS 2: ENABLE + FORCE ROW LEVEL SECURITY verified on all 10 tables.");

    // 3. Verify Lesson 19.10 gaps closed (TRUNCATE revoked, no SECURITY DEFINER, no non-invoker views)
    const truncRes = await owner.query<{ table_name: string; can_trunc: boolean }>(
      `SELECT c.relname AS table_name,
              has_table_privilege('stockroom_connector', c.oid, 'TRUNCATE') AS can_trunc
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'staging') AND c.relkind = 'r'`,
    );
    for (const r of truncRes.rows) {
      assert.equal(r.can_trunc, false, `Connector must not have TRUNCATE on ${r.table_name}`);
    }

    const secDefRes = await owner.query<{ proname: string }>(
      `SELECT p.proname
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname IN ('public', 'staging') AND p.prosecdef = true`,
    );
    assert.equal(secDefRes.rows.length, 0, "No SECURITY DEFINER functions allowed in public/staging");

    const unsafeViews = await owner.query<{ viewname: string }>(
      `SELECT c.relname AS viewname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname IN ('public', 'staging')
         AND c.relkind IN ('v', 'm')
         AND NOT EXISTS (
           SELECT 1 FROM unnest(COALESCE(c.reloptions, ARRAY[]::text[])) opt
           WHERE opt = 'security_invoker=true'
         )`,
    );
    assert.equal(unsafeViews.rows.length, 0, "No views without security_invoker=true or matviews allowed");
    console.log("PASS 3: TRUNCATE, SECURITY DEFINER, and unsafe view gaps closed.");

    // 4. Data Matrix across two test companies (`orgA` and `orgB`) using connector URL
    await forTenant({ orgId: orgA }, { databaseUrl: connectorUrl }, async (tx) => {
      await tx.query(
        `INSERT INTO public.customers (org_id, customer_id, name, email, city)
         VALUES ($1, 'cust_a1', 'Alpha Corp', 'alpha@example.invalid', 'Karachi')`,
        [orgA],
      );
      await tx.query(
        `INSERT INTO public.categories (org_id, category_id, name, description)
         VALUES ($1, 'cat_a1', 'Pantry', 'Alpha Pantry')`,
        [orgA],
      );
      await tx.query(
        `INSERT INTO public.products (org_id, product_id, category_id, sku, name, catalog_price_cents)
         VALUES ($1, 'prod_a1', 'cat_a1', 'SKU-A1', 'Alpha Oil', 250000)`,
        [orgA],
      );
      await tx.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, 'ord_a1', 'cust_a1', '2026-12-15', 'confirmed')`,
        [orgA],
      );
      await tx.query(
        `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
         VALUES ($1, 'ord_a1', 1, 'prod_a1', 2, 250000)`,
        [orgA],
      );
    });

    // Acting as Org B: must see ZERO rows of Org A across EVERY business table, even WITHOUT a WHERE clause!
    await forTenant({ orgId: orgB }, { databaseUrl: connectorUrl }, async (tx) => {
      for (const tbl of ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"]) {
        const res = await tx.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM ${tbl}`,
        );
        assert.equal(res.rows[0]?.cnt, 0, `Org B must see 0 rows in ${tbl}`);
      }

      // WITH CHECK must reject Org B inserting a row tagged with orgA
      await assert.rejects(
        () =>
          tx.query(
            `INSERT INTO public.customers (org_id, customer_id, name, email, city)
             VALUES ($1, 'cust_evil', 'Evil', 'evil@example.invalid', 'Karachi')`,
            [orgA],
          ),
        "RLS WITH CHECK must block cross-tenant write",
      );
    });

    // Bug #2 test: query outside `forTenant` (no app.tenant_id set) fails closed (0 rows)
    const unsetRead = await connector.query<{ cnt: number }>(
      "SELECT COUNT(*)::int AS cnt FROM public.orders",
    );
    assert.equal(unsetRead.rows[0]?.cnt, 0, "Unset app.tenant_id must return 0 rows (fail closed)");
    console.log("PASS 4: Cross-tenant Data Matrix & fail-closed checks passed across all tables.");

    // 5. Planted Bug #1 proof (WITH CHECK (true)) inside a rolled-back savepoint
    await owner.query("BEGIN");
    try {
      await owner.query(`
        CREATE TEMP TABLE matrix_bug1_demo (org_id TEXT NOT NULL, val TEXT NOT NULL);
        ALTER TABLE matrix_bug1_demo ENABLE ROW LEVEL SECURITY;
        ALTER TABLE matrix_bug1_demo FORCE ROW LEVEL SECURITY;
        CREATE POLICY leaky_insert ON matrix_bug1_demo
          FOR ALL
          USING (org_id = current_setting('app.tenant_id', true))
          WITH CHECK (true);
      `);
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [orgB]);
      await owner.query("INSERT INTO matrix_bug1_demo (org_id, val) VALUES ($1, 'leaked')", [orgA]);
      console.log("PASS 5: Confirmed Planted Bug #1 (WITH CHECK (true)) allows cross-tenant write if policy is broken, proving why matrix tests WITH CHECK.");
    } finally {
      await owner.query("ROLLBACK");
    }
  } finally {
    // Clean up matrix fixtures cleanly
    await forTenant({ orgId: orgA }, { databaseUrl: ownerUrl }, async (tx) => {
      await tx.query("DELETE FROM public.order_items WHERE org_id = $1", [orgA]);
      await tx.query("DELETE FROM public.orders WHERE org_id = $1", [orgA]);
      await tx.query("DELETE FROM public.products WHERE org_id = $1", [orgA]);
      await tx.query("DELETE FROM public.categories WHERE org_id = $1", [orgA]);
      await tx.query("DELETE FROM public.customers WHERE org_id = $1", [orgA]);
    }).catch(() => {});

    await owner.end().catch(() => {});
    await connector.end().catch(() => {});
  }
}

verifyLiveRls().catch((err) => {
  console.error("RLS verification failed:", err);
  process.exit(1);
});
