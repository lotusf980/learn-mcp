import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AuthenticatedContext } from "./auth.js";
import { withPgClient } from "./db.js";

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_city",
  "category_breakdown",
  "order_status_summary",
  "average_order_value",
  "price_drift_check",
  "repeat_customers",
  "recent_orders",
] as const;

export const DESIGN_COMPARISONS = [
  "customer_city_consistency",
  "product_price_consistency",
  "multi_item_cell_count",
  "monthly_revenue_accuracy",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];
export type DesignComparison = (typeof DESIGN_COMPARISONS)[number];

const describeSchemaInputSchema = z.object({});

const describeSchemaOutputSchema = z.object({
  orgId: z.string(),
  tables: z.array(
    z.object({
      schema: z.string(),
      table: z.string(),
      role: z.string(),
      primaryKey: z.array(z.string()),
      foreignKeys: z.array(z.string()),
      columns: z.array(
        z.object({
          name: z.string(),
          dataType: z.string(),
          nullable: z.boolean(),
        }),
      ),
    }),
  ),
});

const answerQuestionInputSchema = z.object({
  question: z
    .enum(BUSINESS_QUESTIONS)
    .describe(
      "Which fixed business question to answer: 'monthly_revenue', 'top_products', 'best_customers', 'revenue_by_city', 'category_breakdown', 'order_status_summary', 'average_order_value', 'price_drift_check', 'repeat_customers', or 'recent_orders'.",
    ),
  limit: z
    .number()
    .int()
    .min(1, "Limit must be at least 1.")
    .max(50, "Limit must be 50 or fewer.")
    .default(10)
    .describe("Maximum number of rows to return for ranked or list questions (1-50, default 10)."),
});

const answerQuestionOutputSchema = z.object({
  orgId: z.string(),
  question: z.enum(BUSINESS_QUESTIONS),
  rowCount: z.number().int(),
  rows: z.array(z.record(z.string(), z.unknown())),
  note: z.string().optional(),
});

const compareDesignsInputSchema = z.object({
  comparison: z
    .enum(DESIGN_COMPARISONS)
    .describe(
      "Which schema design comparison to run side by side against staging.flat_sales and the 3NF tables: 'customer_city_consistency', 'product_price_consistency', 'multi_item_cell_count', or 'monthly_revenue_accuracy'.",
    ),
});

const compareDesignsOutputSchema = z.object({
  orgId: z.string(),
  comparison: z.enum(DESIGN_COMPARISONS),
  flatTableRows: z.array(z.record(z.string(), z.unknown())),
  normalizedRows: z.array(z.record(z.string(), z.unknown())),
  anomalySummary: z.string(),
});

const TABLE_ROLE_NOTES: Record<string, string> = {
  "public.customers":
    "3NF customer master table keyed by (org_id, customer_id); stores each customer's email and city once.",
  "public.categories":
    "3NF category lookup keyed by (org_id, category_id); removes transitive category_description dependency.",
  "public.products":
    "3NF product catalog keyed by (org_id, product_id) referencing categories(org_id, category_id).",
  "public.orders":
    "3NF order header keyed by (org_id, order_id) referencing customers(org_id, customer_id).",
  "public.order_items":
    "3NF order lines keyed by (org_id, order_id, line_number); keeps unit_price_cents as a deliberate copy on purpose.",
  "staging.flat_sales":
    "Unnormalized flat spreadsheet staging table kept for design comparisons and anomaly demos.",
};

interface QuestionSpec {
  description: string;
  usesLimit: boolean;
  sql: string;
}

const QUESTION_QUERIES: Record<BusinessQuestion, QuestionSpec> = {
  monthly_revenue: {
    description: "Monthly order count, units sold, and revenue from 3NF tables.",
    usesLimit: true,
    sql: `
      SELECT
        to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS revenue_pkr
      FROM public.orders o
      INNER JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY 1
      ORDER BY 1 ASC
      LIMIT $2
    `,
  },
  top_products: {
    description: "Top products ranked by revenue and units sold.",
    usesLimit: true,
    sql: `
      SELECT
        p.product_id,
        p.name AS product_name,
        c.name AS category_name,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS revenue_pkr
      FROM public.order_items oi
      INNER JOIN public.orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      INNER JOIN public.products p
        ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      INNER JOIN public.categories c
        ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE oi.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY p.product_id, p.name, c.name
      ORDER BY revenue_pkr DESC
      LIMIT $2
    `,
  },
  best_customers: {
    description: "Top customer accounts by total spend and order count.",
    usesLimit: true,
    sql: `
      SELECT
        cu.customer_id,
        cu.name AS customer_name,
        cu.city,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS total_spend_pkr
      FROM public.customers cu
      INNER JOIN public.orders o
        ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      INNER JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE cu.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY cu.customer_id, cu.name, cu.city
      ORDER BY total_spend_pkr DESC
      LIMIT $2
    `,
  },
  revenue_by_city: {
    description: "Total revenue, orders, and distinct customers per city.",
    usesLimit: true,
    sql: `
      SELECT
        cu.city,
        COUNT(DISTINCT cu.customer_id)::int AS customer_count,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS revenue_pkr
      FROM public.customers cu
      INNER JOIN public.orders o
        ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      INNER JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE cu.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY cu.city
      ORDER BY revenue_pkr DESC
      LIMIT $2
    `,
  },
  category_breakdown: {
    description: "Revenue and unit volume across product categories.",
    usesLimit: true,
    sql: `
      SELECT
        c.category_id,
        c.name AS category_name,
        COUNT(DISTINCT p.product_id)::int AS product_count,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS revenue_pkr
      FROM public.categories c
      INNER JOIN public.products p
        ON p.org_id = c.org_id AND p.category_id = c.category_id
      INNER JOIN public.order_items oi
        ON oi.org_id = p.org_id AND oi.product_id = p.product_id
      INNER JOIN public.orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      WHERE c.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY c.category_id, c.name
      ORDER BY revenue_pkr DESC
      LIMIT $2
    `,
  },
  order_status_summary: {
    description: "Order count and revenue grouped by order status.",
    usesLimit: false,
    sql: `
      SELECT
        o.status,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS revenue_pkr
      FROM public.orders o
      INNER JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.status
      ORDER BY order_count DESC
    `,
  },
  average_order_value: {
    description: "Order totals summary: total orders, average, minimum, and maximum order value.",
    usesLimit: false,
    sql: `
      WITH order_totals AS (
        SELECT
          o.order_id,
          SUM(oi.quantity * oi.unit_price_cents) / 100.0 AS total_pkr
        FROM public.orders o
        INNER JOIN public.order_items oi
          ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY o.order_id
      )
      SELECT
        COUNT(*)::int AS total_orders,
        ROUND(AVG(total_pkr), 2)::float8 AS avg_order_value_pkr,
        ROUND(MIN(total_pkr), 2)::float8 AS min_order_value_pkr,
        ROUND(MAX(total_pkr), 2)::float8 AS max_order_value_pkr
      FROM order_totals
    `,
  },
  price_drift_check: {
    description:
      "Lines where order_items.unit_price_cents differs from products.catalog_price_cents (showing historical price preservation).",
    usesLimit: true,
    sql: `
      SELECT
        o.order_id,
        o.order_date::text AS order_date,
        p.name AS product_name,
        ROUND(oi.unit_price_cents / 100.0, 2)::float8 AS historical_unit_price_pkr,
        ROUND(p.catalog_price_cents / 100.0, 2)::float8 AS current_catalog_price_pkr,
        oi.quantity::int AS quantity
      FROM public.order_items oi
      INNER JOIN public.orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      INNER JOIN public.products p
        ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1 AND oi.unit_price_cents <> p.catalog_price_cents
      ORDER BY o.order_date ASC
      LIMIT $2
    `,
  },
  repeat_customers: {
    description: "Customers with 2 or more orders.",
    usesLimit: true,
    sql: `
      SELECT
        cu.customer_id,
        cu.name AS customer_name,
        cu.city,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        MIN(o.order_date)::text AS first_order_date,
        MAX(o.order_date)::text AS latest_order_date
      FROM public.customers cu
      INNER JOIN public.orders o
        ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      WHERE cu.org_id = $1
      GROUP BY cu.customer_id, cu.name, cu.city
      HAVING COUNT(DISTINCT o.order_id) >= 2
      ORDER BY order_count DESC, cu.name ASC
      LIMIT $2
    `,
  },
  recent_orders: {
    description: "Most recent orders with customer and order total.",
    usesLimit: true,
    sql: `
      SELECT
        o.order_id,
        o.order_date::text AS order_date,
        o.status,
        cu.name AS customer_name,
        cu.city,
        ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS order_total_pkr
      FROM public.orders o
      INNER JOIN public.customers cu
        ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      INNER JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.order_date, o.status, cu.name, cu.city
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT $2
    `,
  },
};

export function registerSalesTools(
  server: McpServer,
  authCtx: AuthenticatedContext,
  databaseUrl: string,
): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Database Schema",
      description:
        "Inspect the Neon Postgres tables, columns, data types, primary keys, and composite foreign keys for Stockroom's sales database (3NF public tables plus staging.flat_sales). Returns structure only, with no sample rows.",
      inputSchema: describeSchemaInputSchema,
      outputSchema: describeSchemaOutputSchema,
      annotations: {
        title: "Describe Sales Database Schema",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const tables = await withPgClient(databaseUrl, async (client) => {
        const colRes = await client.query<{
          table_schema: string;
          table_name: string;
          column_name: string;
          data_type: string;
          is_nullable: string;
        }>(`
          SELECT table_schema, table_name, column_name, data_type, is_nullable
          FROM information_schema.columns
          WHERE (table_schema = 'public' AND table_name IN ('customers', 'categories', 'products', 'orders', 'order_items'))
             OR (table_schema = 'staging' AND table_name = 'flat_sales')
          ORDER BY CASE WHEN table_schema = 'public' THEN 0 ELSE 1 END, table_name, ordinal_position
        `);

        const pkRes = await client.query<{
          table_schema: string;
          table_name: string;
          column_name: string;
        }>(`
          SELECT tc.table_schema, tc.table_name, kcu.column_name
          FROM information_schema.table_constraints tc
          INNER JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name
           AND tc.table_schema = kcu.table_schema
          WHERE tc.constraint_type = 'PRIMARY KEY'
            AND ((tc.table_schema = 'public' AND tc.table_name IN ('customers', 'categories', 'products', 'orders', 'order_items'))
              OR (tc.table_schema = 'staging' AND tc.table_name = 'flat_sales'))
          ORDER BY tc.table_schema, tc.table_name, kcu.ordinal_position
        `);

        const fkRes = await client.query<{
          table_schema: string;
          table_name: string;
          constraint_name: string;
          from_cols: string;
          to_table: string;
          to_cols: string;
        }>(`
          SELECT
            tc.table_schema,
            tc.table_name,
            tc.constraint_name,
            string_agg(kcu.column_name, ', ' ORDER BY kcu.ordinal_position) AS from_cols,
            MAX(ccu.table_schema || '.' || ccu.table_name) AS to_table,
            string_agg(ccu.column_name, ', ' ORDER BY kcu.ordinal_position) AS to_cols
          FROM information_schema.table_constraints tc
          INNER JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name
           AND tc.table_schema = kcu.table_schema
          INNER JOIN information_schema.constraint_column_usage ccu
            ON tc.constraint_name = ccu.constraint_name
           AND tc.table_schema = ccu.table_schema
          WHERE tc.constraint_type = 'FOREIGN KEY'
            AND tc.table_schema = 'public'
            AND tc.table_name IN ('customers', 'categories', 'products', 'orders', 'order_items')
          GROUP BY tc.table_schema, tc.table_name, tc.constraint_name
          ORDER BY tc.table_name, tc.constraint_name
        `);

        const grouped = new Map<
          string,
          {
            schema: string;
            table: string;
            role: string;
            primaryKey: string[];
            foreignKeys: string[];
            columns: Array<{
              name: string;
              dataType: string;
              nullable: boolean;
            }>;
          }
        >();

        for (const row of colRes.rows) {
          const key = `${row.table_schema}.${row.table_name}`;
          if (!grouped.has(key)) {
            grouped.set(key, {
              schema: row.table_schema,
              table: row.table_name,
              role: TABLE_ROLE_NOTES[key] ?? "Table",
              primaryKey: [],
              foreignKeys: [],
              columns: [],
            });
          }
          grouped.get(key)!.columns.push({
            name: row.column_name,
            dataType: row.data_type,
            nullable: row.is_nullable === "YES",
          });
        }

        for (const row of pkRes.rows) {
          const entry = grouped.get(`${row.table_schema}.${row.table_name}`);
          if (entry) {
            entry.primaryKey.push(row.column_name);
          }
        }

        for (const row of fkRes.rows) {
          const entry = grouped.get(`${row.table_schema}.${row.table_name}`);
          if (entry) {
            entry.foreignKeys.push(
              `(${row.from_cols}) -> ${row.to_table}(${row.to_cols})`,
            );
          }
        }

        return Array.from(grouped.values());
      });

      const summary = tables
        .map(
          (t) =>
            `- ${t.schema}.${t.table} (PK: ${t.primaryKey.join(", ")}${t.foreignKeys.length ? `; FK: ${t.foreignKeys.join("; ")}` : ""}): ${t.columns.map((c) => c.name).join(", ")}`,
        )
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text: `Sales schema for company ${authCtx.orgId}:\n${summary}`,
          },
        ],
        structuredContent: {
          orgId: authCtx.orgId,
          tables,
        },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Sales Business Question",
      description:
        "Answer one of ten fixed, parameterized business questions (such as monthly_revenue, top_products, best_customers, revenue_by_city, price_drift_check, etc.) from the normalized 3NF Neon tables scoped to your signed-in company. Never accepts raw SQL.",
      inputSchema: answerQuestionInputSchema,
      outputSchema: answerQuestionOutputSchema,
      annotations: {
        title: "Answer Sales Business Question",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question, limit }) => {
      const spec = QUESTION_QUERIES[question];
      const rows = await withPgClient(databaseUrl, async (client) => {
        const params: Array<string | number> = spec.usesLimit
          ? [authCtx.orgId, limit]
          : [authCtx.orgId];
        const res = await client.query<Record<string, unknown>>(spec.sql, params);
        return res.rows;
      });

      const emptyHint =
        rows.length === 0
          ? `No sales rows found for company "${authCtx.orgId}". Run \`npm run db:seed -- --org ${authCtx.orgId}\` to load Stockroom's sample dataset into your company.`
          : undefined;

      const text = emptyHint
        ? emptyHint
        : `${spec.description} (company ${authCtx.orgId}, ${rows.length} row(s)):\n${JSON.stringify(rows, null, 2)}`;

      return {
        content: [{ type: "text", text }],
        structuredContent: {
          orgId: authCtx.orgId,
          question,
          rowCount: rows.length,
          rows,
          ...(emptyHint ? { note: emptyHint } : {}),
        },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs. 3NF Schema Designs",
      description:
        "Run the same sales check against both the unnormalized staging.flat_sales table and the normalized 3NF tables (customers, categories, products, orders, order_items) for your company to expose update, 1NF, and aggregation anomalies.",
      inputSchema: compareDesignsInputSchema,
      outputSchema: compareDesignsOutputSchema,
      annotations: {
        title: "Compare Flat vs. 3NF Schema Designs",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ comparison }) => {
      const result = await withPgClient(databaseUrl, async (client) => {
        switch (comparison) {
          case "customer_city_consistency": {
            const flat = await client.query<Record<string, unknown>>(
              `SELECT
                 customer_id,
                 customer_name,
                 array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities_in_flat_rows,
                 COUNT(DISTINCT customer_city)::int AS distinct_city_count,
                 COUNT(*)::int AS row_count
               FROM staging.flat_sales
               WHERE org_id = $1
               GROUP BY customer_id, customer_name
               HAVING COUNT(DISTINCT customer_city) > 1
               ORDER BY customer_name`,
              [authCtx.orgId],
            );
            const norm = await client.query<Record<string, unknown>>(
              `SELECT
                 customer_id,
                 name AS customer_name,
                 city AS single_canonical_city
               FROM public.customers
               WHERE org_id = $1
               ORDER BY name`,
              [authCtx.orgId],
            );
            return {
              flatRows: flat.rows,
              normRows: norm.rows,
              summary:
                "Update anomaly: in staging.flat_sales, Karachi Foods appears with two conflicting cities ('Karachi' and 'Karachi South') because older rows were not updated when the customer moved. In 3NF public.customers, each customer has one row and one canonical city.",
            };
          }
          case "product_price_consistency": {
            const flat = await client.query<Record<string, unknown>>(
              `SELECT
                 product_id,
                 array_agg(DISTINCT product_name ORDER BY product_name) AS names_in_flat_rows,
                 array_agg(DISTINCT catalog_price_cents ORDER BY catalog_price_cents) AS catalog_prices_cents
               FROM staging.flat_sales
               WHERE org_id = $1 AND position(',' IN product_id) = 0
               GROUP BY product_id
               HAVING COUNT(DISTINCT product_name) > 1 OR COUNT(DISTINCT catalog_price_cents) > 1
               ORDER BY product_id`,
              [authCtx.orgId],
            );
            const norm = await client.query<Record<string, unknown>>(
              `SELECT
                 product_id,
                 name AS canonical_product_name,
                 ROUND(catalog_price_cents / 100.0, 2)::float8 AS current_catalog_price_pkr
               FROM public.products
               WHERE org_id = $1
               ORDER BY product_id`,
              [authCtx.orgId],
            );
            return {
              flatRows: flat.rows,
              normRows: norm.rows,
              summary:
                "Update anomaly: in staging.flat_sales, prod_rice has two spellings ('Basmati Rice 10kg' and 'Basmati Rice 10 kg') and mixed catalog prices. In 3NF public.products, name and current catalog price live in one row, while order_items.unit_price_cents intentionally preserves each historical sale price.",
            };
          }
          case "multi_item_cell_count": {
            const flat = await client.query<Record<string, unknown>>(
              `SELECT
                 row_id,
                 order_id,
                 product_id,
                 product_name,
                 category_name
               FROM staging.flat_sales
               WHERE org_id = $1 AND position(',' IN product_id) > 0
               ORDER BY row_id`,
              [authCtx.orgId],
            );
            const norm = await client.query<Record<string, unknown>>(
              `SELECT
                 oi.order_id,
                 oi.line_number,
                 p.product_id,
                 p.name AS product_name,
                 oi.quantity,
                 ROUND(oi.unit_price_cents / 100.0, 2)::float8 AS unit_price_pkr
               FROM public.order_items oi
               INNER JOIN public.products p
                 ON p.org_id = oi.org_id AND p.product_id = oi.product_id
               WHERE oi.org_id = $1 AND oi.order_id IN ('ord_1026', 'ord_1027')
               ORDER BY oi.order_id, oi.line_number`,
              [authCtx.orgId],
            );
            return {
              flatRows: flat.rows,
              normRows: norm.rows,
              summary:
                "1NF violation: staging.flat_sales packs two products into one comma-separated cell on rows 29 and 30, breaking per-product SQL joins and counts. 1NF/3NF splits them into atomic rows in public.order_items.",
            };
          }
          case "monthly_revenue_accuracy": {
            const flat = await client.query<Record<string, unknown>>(
              `SELECT
                 to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
                 COUNT(*)::int AS flat_row_count,
                 ROUND(SUM(quantity * unit_price_cents) / 100.0, 2)::float8 AS flat_revenue_pkr
               FROM staging.flat_sales
               WHERE org_id = $1 AND order_status <> 'cancelled'
               GROUP BY 1
               ORDER BY 1 DESC
               LIMIT 3`,
              [authCtx.orgId],
            );
            const norm = await client.query<Record<string, unknown>>(
              `SELECT
                 to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                 COUNT(DISTINCT o.order_id)::int AS order_count,
                 ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS normalized_revenue_pkr
               FROM public.orders o
               INNER JOIN public.order_items oi
                 ON oi.org_id = o.org_id AND oi.order_id = o.order_id
               WHERE o.org_id = $1 AND o.status <> 'cancelled'
               GROUP BY 1
               ORDER BY 1 DESC
               LIMIT 3`,
              [authCtx.orgId],
            );
            return {
              flatRows: flat.rows,
              normRows: norm.rows,
              summary:
                "When multi-product rows exist in staging.flat_sales, flat totals mix bundle prices with shared quantities and cannot break revenue down by individual product. Normalized order_items records exact per-item quantity and unit_price_cents.",
            };
          }
        }
      });

      return {
        content: [
          {
            type: "text",
            text: `Design comparison (${comparison}) for company ${authCtx.orgId}:\n${result.summary}\n\nFlat table rows: ${JSON.stringify(result.flatRows)}\nNormalized 3NF rows: ${JSON.stringify(result.normRows)}`,
          },
        ],
        structuredContent: {
          orgId: authCtx.orgId,
          comparison,
          flatTableRows: result.flatRows,
          normalizedRows: result.normRows,
          anomalySummary: result.summary,
        },
      };
    },
  );
}
