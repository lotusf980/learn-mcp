import path from "node:path";
import { Client } from "pg";
import { forTenant } from "../src/db.ts";
import { resolveCliDatabaseUrl } from "./env.ts";

const DEMO_ORG_ID = "org_demo_stockroom";

interface DemoSnapshot {
  flatSales: Array<{
    order_id: string;
    order_date: string;
    order_status: string;
    customer_id: string;
    customer_name: string;
    customer_email: string;
    customer_city: string;
    product_id: string;
    product_name: string;
    category_name: string;
    category_description: string;
    catalog_price_cents: number;
    unit_price_cents: number;
    quantity: number;
  }>;
  customers: Array<{
    customer_id: string;
    name: string;
    email: string;
    city: string;
  }>;
  categories: Array<{
    category_id: string;
    name: string;
    description: string;
  }>;
  products: Array<{
    product_id: string;
    category_id: string;
    sku: string;
    name: string;
    catalog_price_cents: number;
    is_active: boolean;
  }>;
  orders: Array<{
    order_id: string;
    customer_id: string;
    order_date: string;
    status: string;
  }>;
  orderItems: Array<{
    order_id: string;
    line_number: number;
    product_id: string;
    quantity: number;
    unit_price_cents: number;
  }>;
}

/**
 * Copies the sample Stockroom dataset from `org_demo_stockroom` into the
 * target company (`targetOrgId`) while respecting FORCE ROW LEVEL SECURITY:
 * Step 1 reads demo rows under `app.tenant_id = 'org_demo_stockroom'`, then
 * Step 2 writes them under `app.tenant_id = targetOrgId`.
 */
export async function seedCompanyFromDemo(
  databaseUrl: string,
  targetOrgId: string,
): Promise<void> {
  if (!targetOrgId.trim()) {
    throw new Error("Target org_id must not be empty.");
  }

  // Preflight check before seeding (uses catalog metadata only, no tenant rows).
  const probeClient = new Client({ connectionString: databaseUrl });
  probeClient.on("error", (err) => {
    console.error("Postgres preflight client error:", err.message);
  });
  await probeClient.connect();
  try {
    const preflight = await probeClient.query<{
      staging_table: string | null;
      public_orders: string | null;
      row_seq: string | null;
    }>(
      `SELECT
         to_regclass('staging.flat_sales')::text AS staging_table,
         to_regclass('public.orders')::text AS public_orders,
         to_regclass('staging.flat_sales_row_id_seq')::text AS row_seq`,
    );
    if (
      !preflight.rows[0]?.staging_table ||
      !preflight.rows[0]?.public_orders ||
      !preflight.rows[0]?.row_seq
    ) {
      throw new Error(
        "Neon schema is not initialized yet for Step 06. Run 'npm run db:migrate' first, then retry 'npm run db:seed'.",
      );
    }
  } finally {
    await probeClient.end().catch(() => {});
  }

  const demo = await forTenant<DemoSnapshot>(
    { orgId: DEMO_ORG_ID },
    { databaseUrl },
    async (client) => {
      const flatSales = (
        await client.query<DemoSnapshot["flatSales"][number]>(
          `SELECT order_id, order_date::text AS order_date, order_status,
                  customer_id, customer_name, customer_email, customer_city,
                  product_id, product_name, category_name, category_description,
                  catalog_price_cents, unit_price_cents, quantity
           FROM staging.flat_sales
           WHERE org_id = $1
           ORDER BY row_id ASC`,
          [DEMO_ORG_ID],
        )
      ).rows;

      if (flatSales.length === 0) {
        throw new Error(
          `Demo dataset '${DEMO_ORG_ID}' is missing. Run 'npm run db:migrate' first.`,
        );
      }

      const customers = (
        await client.query<DemoSnapshot["customers"][number]>(
          `SELECT customer_id, name, email, city
           FROM public.customers WHERE org_id = $1`,
          [DEMO_ORG_ID],
        )
      ).rows;
      const categories = (
        await client.query<DemoSnapshot["categories"][number]>(
          `SELECT category_id, name, description
           FROM public.categories WHERE org_id = $1`,
          [DEMO_ORG_ID],
        )
      ).rows;
      const products = (
        await client.query<DemoSnapshot["products"][number]>(
          `SELECT product_id, category_id, sku, name, catalog_price_cents, is_active
           FROM public.products WHERE org_id = $1`,
          [DEMO_ORG_ID],
        )
      ).rows;
      const orders = (
        await client.query<DemoSnapshot["orders"][number]>(
          `SELECT order_id, customer_id, order_date::text AS order_date, status
           FROM public.orders WHERE org_id = $1`,
          [DEMO_ORG_ID],
        )
      ).rows;
      const orderItems = (
        await client.query<DemoSnapshot["orderItems"][number]>(
          `SELECT order_id, line_number, product_id, quantity, unit_price_cents
           FROM public.order_items WHERE org_id = $1`,
          [DEMO_ORG_ID],
        )
      ).rows;

      return { flatSales, customers, categories, products, orders, orderItems };
    },
  );

  await forTenant({ orgId: targetOrgId }, { databaseUrl }, async (client) => {
    for (const row of demo.flatSales) {
      await client.query(
        `INSERT INTO staging.flat_sales (
           row_id, org_id, order_id, order_date, order_status,
           customer_id, customer_name, customer_email, customer_city,
           product_id, product_name, category_name, category_description,
           catalog_price_cents, unit_price_cents, quantity
         )
         SELECT
           nextval('staging.flat_sales_row_id_seq'),
           $1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
         WHERE NOT EXISTS (
           SELECT 1 FROM staging.flat_sales
           WHERE org_id = $1 AND order_id = $2 AND product_id = $9
         )`,
        [
          targetOrgId,
          row.order_id,
          row.order_date,
          row.order_status,
          row.customer_id,
          row.customer_name,
          row.customer_email,
          row.customer_city,
          row.product_id,
          row.product_name,
          row.category_name,
          row.category_description,
          row.catalog_price_cents,
          row.unit_price_cents,
          row.quantity,
        ],
      );
    }

    for (const c of demo.customers) {
      await client.query(
        `INSERT INTO public.customers (org_id, customer_id, name, email, city)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, customer_id) DO NOTHING`,
        [targetOrgId, c.customer_id, c.name, c.email, c.city],
      );
    }

    for (const cat of demo.categories) {
      await client.query(
        `INSERT INTO public.categories (org_id, category_id, name, description)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        [targetOrgId, cat.category_id, cat.name, cat.description],
      );
    }

    for (const p of demo.products) {
      await client.query(
        `INSERT INTO public.products (org_id, product_id, category_id, sku, name, catalog_price_cents, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (org_id, product_id) DO NOTHING`,
        [
          targetOrgId,
          p.product_id,
          p.category_id,
          p.sku,
          p.name,
          p.catalog_price_cents,
          p.is_active,
        ],
      );
    }

    for (const o of demo.orders) {
      await client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, $2, $3, $4::date, $5)
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [targetOrgId, o.order_id, o.customer_id, o.order_date, o.status],
      );
    }

    for (const oi of demo.orderItems) {
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
        [
          targetOrgId,
          oi.order_id,
          oi.line_number,
          oi.product_id,
          oi.quantity,
          oi.unit_price_cents,
        ],
      );
    }
  });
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

  const orgArgIdx = process.argv.indexOf("--org");
  const targetOrgId =
    (orgArgIdx >= 0 ? process.argv[orgArgIdx + 1] : undefined) ??
    process.env.SEED_ORG_ID;

  if (!databaseUrl) {
    console.error(
      `Missing ${envKey}. Set it in your environment or step-06-neon-production/.dev.vars.`,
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
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
