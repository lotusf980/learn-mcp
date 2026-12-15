import path from "node:path";
import { Client } from "pg";
import { normalizeDatabaseUrl, resolveCliDatabaseUrl } from "./env.ts";

const DEMO_ORG_ID = "org_demo_stockroom";

/**
 * Copies the sample Stockroom dataset from `org_demo_stockroom` into the
 * target company (`targetOrgId`) so a signed-in learner sees realistic data
 * immediately in Claude and ChatGPT.
 */
export async function seedCompanyFromDemo(
  databaseUrl: string,
  targetOrgId: string,
): Promise<void> {
  if (!targetOrgId.trim()) {
    throw new Error("Target org_id must not be empty.");
  }

  const normalizedUrl = normalizeDatabaseUrl(databaseUrl);
  const client = new Client({ connectionString: normalizedUrl });
  client.on("error", (err) => {
    console.error("Postgres seed client error:", err);
  });

  await client.connect();
  try {
    const preflight = await client.query<{
      staging_table: string | null;
      public_orders: string | null;
    }>(
      `SELECT
         to_regclass('staging.flat_sales')::text AS staging_table,
         to_regclass('public.orders')::text AS public_orders`,
    );
    if (!preflight.rows[0]?.staging_table || !preflight.rows[0]?.public_orders) {
      throw new Error(
        "Neon schema is not initialized yet (missing staging.flat_sales or public.orders). Run 'npm run db:migrate' first, then retry 'npm run db:seed'.",
      );
    }

    const demoCount = await client.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM staging.flat_sales WHERE org_id = $1",
      [DEMO_ORG_ID],
    );
    if ((demoCount.rows[0]?.count ?? 0) === 0) {
      throw new Error(
        `Demo dataset '${DEMO_ORG_ID}' is missing from staging.flat_sales. Ensure migration 001_staging_flat_sales.sql has been applied via 'npm run db:migrate'.`,
      );
    }

    await client.query("BEGIN");

    const maxRowRes = await client.query<{ max_id: number }>(
      "SELECT COALESCE(MAX(row_id), 0)::int AS max_id FROM staging.flat_sales",
    );
    const offset = maxRowRes.rows[0]?.max_id ?? 0;

    await client.query(
      `INSERT INTO staging.flat_sales (
         row_id, org_id, order_id, order_date, order_status,
         customer_id, customer_name, customer_email, customer_city,
         product_id, product_name, category_name, category_description,
         catalog_price_cents, unit_price_cents, quantity
       )
       SELECT
         $2 + ROW_NUMBER() OVER (ORDER BY row_id),
         $1, order_id, order_date, order_status,
         customer_id, customer_name, customer_email, customer_city,
         product_id, product_name, category_name, category_description,
         catalog_price_cents, unit_price_cents, quantity
       FROM staging.flat_sales s
       WHERE s.org_id = $3
         AND NOT EXISTS (
           SELECT 1 FROM staging.flat_sales existing
           WHERE existing.org_id = $1 AND existing.order_id = s.order_id AND existing.product_id = s.product_id
         )`,
      [targetOrgId, offset, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city
       FROM public.customers WHERE org_id = $2
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.categories (org_id, category_id, name, description)
       SELECT $1, category_id, name, description
       FROM public.categories WHERE org_id = $2
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.products (org_id, product_id, category_id, sku, name, catalog_price_cents, is_active)
       SELECT $1, product_id, category_id, sku, name, catalog_price_cents, is_active
       FROM public.products WHERE org_id = $2
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
       SELECT $1, order_id, customer_id, order_date, status
       FROM public.orders WHERE org_id = $2
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
       SELECT $1, order_id, line_number, product_id, quantity, unit_price_cents
       FROM public.order_items WHERE org_id = $2
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
      [targetOrgId, DEMO_ORG_ID],
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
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
  const databaseUrl = resolveCliDatabaseUrl(stepDir);

  const orgArgIdx = process.argv.indexOf("--org");
  const targetOrgId =
    (orgArgIdx >= 0 ? process.argv[orgArgIdx + 1] : undefined) ??
    process.env.SEED_ORG_ID;

  if (!databaseUrl) {
    console.error(
      "Missing DATABASE_URL. Set it in your environment or step-05-relational-databases/.dev.vars.",
    );
    process.exit(1);
  }
  if (!targetOrgId) {
    console.error(
      "Missing target org ID. Pass --org <org_id> (e.g. npm run db:seed -- --org org_abc123) or set SEED_ORG_ID.",
    );
    process.exit(1);
  }

  seedCompanyFromDemo(databaseUrl, targetOrgId)
    .then(() => {
      console.log(`Seeded Stockroom demo sales data into company ${targetOrgId}.`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
