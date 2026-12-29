import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AuthenticatedContext } from "./auth.js";
import { type DatabaseBinding, forTenant } from "./db.js";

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

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "shipped",
  "delivered",
  "cancelled",
] as const;

export const SUMMARY_GROUPINGS = ["month", "product", "customer"] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];
export type DesignComparison = (typeof DESIGN_COMPARISONS)[number];

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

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
    .describe(
      "Maximum number of rows to return for ranked or list questions (1-50, default 10).",
    ),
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

const listOrdersInputSchema = z.object({
  dateFrom: z
    .string()
    .regex(isoDateRegex, "dateFrom must be YYYY-MM-DD.")
    .optional()
    .describe("Inclusive start order_date filter (YYYY-MM-DD)."),
  dateTo: z
    .string()
    .regex(isoDateRegex, "dateTo must be YYYY-MM-DD.")
    .optional()
    .describe("Inclusive end order_date filter (YYYY-MM-DD)."),
  customerId: z
    .string()
    .trim()
    .min(1, "customerId must not be empty when provided.")
    .max(64, "customerId must be 64 characters or fewer.")
    .optional()
    .describe("Optional customer_id filter (e.g. 'cust_kf')."),
  productId: z
    .string()
    .trim()
    .min(1, "productId must not be empty when provided.")
    .max(64, "productId must be 64 characters or fewer.")
    .optional()
    .describe("Optional product_id filter to find orders containing that product."),
  status: z
    .enum(ORDER_STATUSES)
    .optional()
    .describe(
      "Optional order status filter: 'pending', 'confirmed', 'shipped', 'delivered', or 'cancelled'.",
    ),
  limit: z
    .number()
    .int()
    .min(1, "Limit must be at least 1.")
    .max(50, "Limit must be 50 or fewer.")
    .default(10)
    .describe("Orders per page (1-50, default 10)."),
  cursor: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .optional()
    .describe("Opaque nextCursor returned by a previous list_orders call."),
});

const listOrdersOutputSchema = z.object({
  orgId: z.string(),
  orders: z.array(
    z.object({
      orderId: z.string(),
      orderDate: z.string(),
      status: z.string(),
      customerId: z.string(),
      customerName: z.string(),
      customerCity: z.string(),
      lineCount: z.number().int(),
      unitsTotal: z.number().int(),
      orderTotalPkr: z.number(),
    }),
  ),
  hasMore: z.boolean(),
  nextCursor: z.string().nullable(),
  pageSummary: z.object({
    returnedCount: z.number().int(),
    pageTotalPkr: z.number(),
  }),
});

const getSalesSummaryInputSchema = z.object({
  groupBy: z
    .enum(SUMMARY_GROUPINGS)
    .default("month")
    .describe(
      "Dimension to aggregate non-cancelled sales by: 'month', 'product', or 'customer'.",
    ),
  dateFrom: z
    .string()
    .regex(isoDateRegex, "dateFrom must be YYYY-MM-DD.")
    .optional()
    .describe("Inclusive start order_date filter (YYYY-MM-DD)."),
  dateTo: z
    .string()
    .regex(isoDateRegex, "dateTo must be YYYY-MM-DD.")
    .optional()
    .describe("Inclusive end order_date filter (YYYY-MM-DD)."),
  limit: z
    .number()
    .int()
    .min(1, "Limit must be at least 1.")
    .max(25, "Limit must be 25 or fewer.")
    .default(10)
    .describe("Maximum grouped buckets to return (1-25, default 10)."),
});

const getSalesSummaryOutputSchema = z.object({
  orgId: z.string(),
  groupBy: z.enum(SUMMARY_GROUPINGS),
  totals: z.object({
    orderCount: z.number().int(),
    unitsSold: z.number().int(),
    revenuePkr: z.number(),
  }),
  rows: z.array(z.record(z.string(), z.unknown())),
});

const createOrderInputSchema = z.object({
  customerId: z
    .string()
    .trim()
    .min(1, "customerId is required.")
    .max(64, "customerId must be 64 characters or fewer.")
    .describe("Existing customer_id in your company (for example 'cust_kf')."),
  orderDate: z
    .string()
    .regex(isoDateRegex, "orderDate must be YYYY-MM-DD.")
    .optional()
    .describe("Order date in YYYY-MM-DD (defaults to today in UTC)."),
  status: z
    .enum(["pending", "confirmed"])
    .default("confirmed")
    .describe("Initial order status ('pending' or 'confirmed', default 'confirmed')."),
  items: z
    .array(
      z.object({
        productId: z
          .string()
          .trim()
          .min(1, "productId is required.")
          .max(64, "productId must be 64 characters or fewer."),
        quantity: z
          .number()
          .int("quantity must be a whole number.")
          .min(1, "quantity must be at least 1.")
          .max(10000, "quantity must be 10,000 or fewer per line."),
      }),
    )
    .min(1, "Order must contain at least 1 item.")
    .max(20, "Order cannot contain more than 20 items.")
    .describe("Line items to include in the new order; prices come from the product catalog."),
});

const createOrderOutputSchema = z.object({
  orgId: z.string(),
  orderId: z.string(),
  customerId: z.string(),
  customerName: z.string(),
  orderDate: z.string(),
  status: z.enum(["pending", "confirmed"]),
  lineCount: z.number().int(),
  orderTotalPkr: z.number(),
  items: z.array(
    z.object({
      lineNumber: z.number().int(),
      productId: z.string(),
      productName: z.string(),
      quantity: z.number().int(),
      unitPricePkr: z.number(),
      lineTotalPkr: z.number(),
    }),
  ),
});

class RecoverableToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecoverableToolError";
  }
}

function encodeOrderCursor(orderDate: string, orderId: string): string {
  return btoa(JSON.stringify({ d: orderDate, i: orderId }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeOrderCursor(
  rawCursor: string,
): { orderDate: string; orderId: string } {
  try {
    const padded =
      rawCursor.replace(/-/g, "+").replace(/_/g, "/") +
      "===".slice((rawCursor.length + 3) % 4);
    const parsed = JSON.parse(atob(padded)) as { d?: unknown; i?: unknown };
    if (
      typeof parsed.d !== "string" ||
      !isoDateRegex.test(parsed.d) ||
      typeof parsed.i !== "string" ||
      !parsed.i.trim()
    ) {
      throw new Error("Invalid cursor fields");
    }
    return { orderDate: parsed.d, orderId: parsed.i };
  } catch {
    throw new RecoverableToolError(
      "Invalid pagination cursor. Omit cursor to start from the most recent orders.",
    );
  }
}

const TABLE_ROLE_NOTES: Record<string, string> = {
  "public.customers":
    "3NF customer master table keyed by (org_id, customer_id) with FORCE ROW LEVEL SECURITY.",
  "public.categories":
    "3NF category lookup keyed by (org_id, category_id) with FORCE ROW LEVEL SECURITY.",
  "public.products":
    "3NF product catalog keyed by (org_id, product_id) referencing categories(org_id, category_id) with FORCE RLS.",
  "public.orders":
    "3NF order header keyed by (org_id, order_id) referencing customers(org_id, customer_id) with FORCE RLS.",
  "public.order_items":
    "3NF order lines keyed by (org_id, order_id, line_number); copies unit_price_cents intentionally with FORCE RLS.",
  "staging.flat_sales":
    "Unnormalized flat spreadsheet staging table kept for design comparisons under FORCE RLS.",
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
    description:
      "Order totals summary: total orders, average, minimum, and maximum order value.",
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
      "Lines where order_items.unit_price_cents differs from products.catalog_price_cents (historical price preservation).",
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

function toolErrorResponse(err: unknown) {
  const message =
    err instanceof RecoverableToolError
      ? err.message
      : "Unable to complete the database operation for your company.";
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

export function registerSalesTools(
  server: McpServer,
  authCtx: AuthenticatedContext,
  dbBinding: DatabaseBinding,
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
      const tables = await forTenant(authCtx, dbBinding, async (client) => {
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
            ns.nspname AS table_schema,
            cls.relname AS table_name,
            con.conname AS constraint_name,
            string_agg(att_from.attname, ', ' ORDER BY ord.pos) AS from_cols,
            MAX(ref_ns.nspname || '.' || ref_cls.relname) AS to_table,
            string_agg(att_to.attname, ', ' ORDER BY ord.pos) AS to_cols
          FROM pg_constraint con
          INNER JOIN pg_class cls ON cls.oid = con.conrelid
          INNER JOIN pg_namespace ns ON ns.oid = cls.relnamespace
          INNER JOIN pg_class ref_cls ON ref_cls.oid = con.confrelid
          INNER JOIN pg_namespace ref_ns ON ref_ns.oid = ref_cls.relnamespace
          CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS ord(from_attnum, to_attnum, pos)
          INNER JOIN pg_attribute att_from ON att_from.attrelid = con.conrelid AND att_from.attnum = ord.from_attnum
          INNER JOIN pg_attribute att_to ON att_to.attrelid = con.confrelid AND att_to.attnum = ord.to_attnum
          WHERE con.contype = 'f'
            AND ns.nspname = 'public'
            AND cls.relname IN ('customers', 'categories', 'products', 'orders', 'order_items')
          GROUP BY ns.nspname, cls.relname, con.conname
          ORDER BY cls.relname, con.conname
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
    "list_orders",
    {
      title: "List Orders (Paginated)",
      description:
        "List orders for your company with optional filters (dateFrom, dateTo, customerId, productId, status) and cursor-based keyset pagination so large order histories never overflow context.",
      inputSchema: listOrdersInputSchema,
      outputSchema: listOrdersOutputSchema,
      annotations: {
        title: "List Orders (Paginated)",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ dateFrom, dateTo, customerId, productId, status, limit, cursor }) => {
      try {
        if (dateFrom && dateTo && dateFrom > dateTo) {
          throw new RecoverableToolError(
            "dateFrom must be earlier than or equal to dateTo.",
          );
        }

        const decodedCursor = cursor ? decodeOrderCursor(cursor) : null;
        const rows = await forTenant(authCtx, dbBinding, async (client) => {
          const res = await client.query<{
            order_id: string;
            order_date: string;
            status: string;
            customer_id: string;
            customer_name: string;
            customer_city: string;
            line_count: number;
            units_total: number;
            order_total_pkr: number;
          }>(
            `SELECT
               o.order_id,
               o.order_date::text AS order_date,
               o.status,
               cu.customer_id,
               cu.name AS customer_name,
               cu.city AS customer_city,
               COUNT(oi.line_number)::int AS line_count,
               COALESCE(SUM(oi.quantity), 0)::int AS units_total,
               ROUND(COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0) / 100.0, 2)::float8 AS order_total_pkr
             FROM public.orders o
             INNER JOIN public.customers cu
               ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
             INNER JOIN public.order_items oi
               ON oi.org_id = o.org_id AND oi.order_id = o.order_id
             WHERE o.org_id = $1
               AND ($2::date IS NULL OR o.order_date >= $2::date)
               AND ($3::date IS NULL OR o.order_date <= $3::date)
               AND ($4::text IS NULL OR o.customer_id = $4)
               AND ($5::text IS NULL OR o.status = $5)
               AND ($6::text IS NULL OR EXISTS (
                 SELECT 1 FROM public.order_items f_oi
                 WHERE f_oi.org_id = o.org_id
                   AND f_oi.order_id = o.order_id
                   AND f_oi.product_id = $6
               ))
               AND ($7::date IS NULL OR (o.order_date, o.order_id) < ($7::date, $8::text))
             GROUP BY o.order_id, o.order_date, o.status, cu.customer_id, cu.name, cu.city
             ORDER BY o.order_date DESC, o.order_id DESC
             LIMIT $9`,
            [
              authCtx.orgId,
              dateFrom ?? null,
              dateTo ?? null,
              customerId ?? null,
              status ?? null,
              productId ?? null,
              decodedCursor?.orderDate ?? null,
              decodedCursor?.orderId ?? null,
              limit + 1,
            ],
          );
          return res.rows;
        });

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const orders = pageRows.map((row) => ({
          orderId: row.order_id,
          orderDate: row.order_date,
          status: row.status,
          customerId: row.customer_id,
          customerName: row.customer_name,
          customerCity: row.customer_city,
          lineCount: row.line_count,
          unitsTotal: row.units_total,
          orderTotalPkr: row.order_total_pkr,
        }));
        const last = orders[orders.length - 1];
        const nextCursor =
          hasMore && last
            ? encodeOrderCursor(last.orderDate, last.orderId)
            : null;
        const pageTotalPkr = Number(
          orders.reduce((acc, o) => acc + o.orderTotalPkr, 0).toFixed(2),
        );

        const text =
          orders.length === 0
            ? `No matching orders found for company ${authCtx.orgId}.`
            : `Showing ${orders.length} order(s) (page total PKR ${pageTotalPkr.toLocaleString("en-PK")}${hasMore ? "; more pages available with nextCursor" : ""}):\n` +
              orders
                .map(
                  (o) =>
                    `- ${o.orderId} (${o.orderDate}, ${o.status}): ${o.customerName} [${o.customerCity}] — ${o.lineCount} line(s), ${o.unitsTotal} units, PKR ${o.orderTotalPkr}`,
                )
                .join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: {
            orgId: authCtx.orgId,
            orders,
            hasMore,
            nextCursor,
            pageSummary: {
              returnedCount: orders.length,
              pageTotalPkr,
            },
          },
        };
      } catch (err) {
        return toolErrorResponse(err);
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Summarize non-cancelled sales for your company grouped by 'month', 'product', or 'customer', with optional dateFrom/dateTo filters and compact grand totals.",
      inputSchema: getSalesSummaryInputSchema,
      outputSchema: getSalesSummaryOutputSchema,
      annotations: {
        title: "Get Sales Summary",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ groupBy, dateFrom, dateTo, limit }) => {
      try {
        if (dateFrom && dateTo && dateFrom > dateTo) {
          throw new RecoverableToolError(
            "dateFrom must be earlier than or equal to dateTo.",
          );
        }

        const result = await forTenant(authCtx, dbBinding, async (client) => {
          const totalsRes = await client.query<{
            order_count: number;
            units_sold: number;
            revenue_pkr: number;
          }>(
            `SELECT
               COUNT(DISTINCT o.order_id)::int AS order_count,
               COALESCE(SUM(oi.quantity), 0)::int AS units_sold,
               ROUND(COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0) / 100.0, 2)::float8 AS revenue_pkr
             FROM public.orders o
             INNER JOIN public.order_items oi
               ON oi.org_id = o.org_id AND oi.order_id = o.order_id
             WHERE o.org_id = $1
               AND o.status <> 'cancelled'
               AND ($2::date IS NULL OR o.order_date >= $2::date)
               AND ($3::date IS NULL OR o.order_date <= $3::date)`,
            [authCtx.orgId, dateFrom ?? null, dateTo ?? null],
          );

          let breakdownSql: string;
          if (groupBy === "month") {
            breakdownSql = `
              SELECT
                to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                COUNT(DISTINCT o.order_id)::int AS order_count,
                SUM(oi.quantity)::int AS units_sold,
                ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS revenue_pkr
              FROM public.orders o
              INNER JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              WHERE o.org_id = $1
                AND o.status <> 'cancelled'
                AND ($2::date IS NULL OR o.order_date >= $2::date)
                AND ($3::date IS NULL OR o.order_date <= $3::date)
              GROUP BY 1
              ORDER BY 1 DESC
              LIMIT $4
            `;
          } else if (groupBy === "product") {
            breakdownSql = `
              SELECT
                p.product_id,
                p.name AS product_name,
                c.name AS category_name,
                COUNT(DISTINCT o.order_id)::int AS order_count,
                SUM(oi.quantity)::int AS units_sold,
                ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS revenue_pkr
              FROM public.orders o
              INNER JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              INNER JOIN public.products p
                ON p.org_id = oi.org_id AND p.product_id = oi.product_id
              INNER JOIN public.categories c
                ON c.org_id = p.org_id AND c.category_id = p.category_id
              WHERE o.org_id = $1
                AND o.status <> 'cancelled'
                AND ($2::date IS NULL OR o.order_date >= $2::date)
                AND ($3::date IS NULL OR o.order_date <= $3::date)
              GROUP BY p.product_id, p.name, c.name
              ORDER BY revenue_pkr DESC
              LIMIT $4
            `;
          } else {
            breakdownSql = `
              SELECT
                cu.customer_id,
                cu.name AS customer_name,
                cu.city,
                COUNT(DISTINCT o.order_id)::int AS order_count,
                SUM(oi.quantity)::int AS units_sold,
                ROUND(SUM(oi.quantity * oi.unit_price_cents) / 100.0, 2)::float8 AS revenue_pkr
              FROM public.orders o
              INNER JOIN public.customers cu
                ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
              INNER JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              WHERE o.org_id = $1
                AND o.status <> 'cancelled'
                AND ($2::date IS NULL OR o.order_date >= $2::date)
                AND ($3::date IS NULL OR o.order_date <= $3::date)
              GROUP BY cu.customer_id, cu.name, cu.city
              ORDER BY revenue_pkr DESC
              LIMIT $4
            `;
          }

          const rowsRes = await client.query<Record<string, unknown>>(
            breakdownSql,
            [authCtx.orgId, dateFrom ?? null, dateTo ?? null, limit],
          );

          const rawTotals = totalsRes.rows[0];
          return {
            totals: {
              orderCount: rawTotals?.order_count ?? 0,
              unitsSold: rawTotals?.units_sold ?? 0,
              revenuePkr: rawTotals?.revenue_pkr ?? 0,
            },
            rows: rowsRes.rows,
          };
        });

        const text = `Sales summary by ${groupBy} for company ${authCtx.orgId} (${result.totals.orderCount} orders, ${result.totals.unitsSold} units, PKR ${result.totals.revenuePkr}):\n${JSON.stringify(result.rows, null, 2)}`;

        return {
          content: [{ type: "text", text }],
          structuredContent: {
            orgId: authCtx.orgId,
            groupBy,
            totals: result.totals,
            rows: result.rows,
          },
        };
      } catch (err) {
        return toolErrorResponse(err);
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Sales Order",
      description:
        "Record a new customer order and its line items atomically in one transaction for your company, copying each product's current catalog price into unit_price_cents.",
      inputSchema: createOrderInputSchema,
      outputSchema: createOrderOutputSchema,
      annotations: {
        title: "Create Sales Order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customerId, orderDate, status, items }) => {
      try {
        const seenProducts = new Set<string>();
        for (const item of items) {
          if (seenProducts.has(item.productId)) {
            throw new RecoverableToolError(
              `Duplicate productId '${item.productId}' in items. Combine quantities for each product into a single line.`,
            );
          }
          seenProducts.add(item.productId);
        }

        const effectiveDate =
          orderDate ?? new Date().toISOString().slice(0, 10);

        const created = await forTenant(authCtx, dbBinding, async (client) => {
          const customerRes = await client.query<{
            customer_id: string;
            name: string;
          }>(
            `SELECT customer_id, name
             FROM public.customers
             WHERE org_id = $1 AND customer_id = $2
             LIMIT 1`,
            [authCtx.orgId, customerId],
          );
          const customer = customerRes.rows[0];
          if (!customer) {
            throw new RecoverableToolError(
              `Customer '${customerId}' was not found.`,
            );
          }

          const requestedIds = items.map((i) => i.productId);
          const productsRes = await client.query<{
            product_id: string;
            name: string;
            catalog_price_cents: number;
          }>(
            `SELECT product_id, name, catalog_price_cents
             FROM public.products
             WHERE org_id = $1
               AND product_id = ANY($2::text[])
               AND is_active = true`,
            [authCtx.orgId, requestedIds],
          );

          const productMap = new Map(
            productsRes.rows.map((p) => [p.product_id, p]),
          );
          for (const id of requestedIds) {
            if (!productMap.has(id)) {
              throw new RecoverableToolError(
                `Product '${id}' was not found or is inactive.`,
              );
            }
          }

          const orderId = `ord_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
          await client.query(
            `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
             VALUES ($1, $2, $3, $4::date, $5)`,
            [authCtx.orgId, orderId, customer.customer_id, effectiveDate, status],
          );

          let totalCents = 0;
          const insertedItems: Array<{
            lineNumber: number;
            productId: string;
            productName: string;
            quantity: number;
            unitPricePkr: number;
            lineTotalPkr: number;
          }> = [];

          for (let idx = 0; idx < items.length; idx++) {
            const lineNumber = idx + 1;
            const line = items[idx]!;
            const product = productMap.get(line.productId)!;
            const lineCents = line.quantity * product.catalog_price_cents;
            totalCents += lineCents;

            await client.query(
              `INSERT INTO public.order_items (
                 org_id, order_id, line_number, product_id, quantity, unit_price_cents
               )
               VALUES ($1, $2, $3, $4, $5, $6)`,
              [
                authCtx.orgId,
                orderId,
                lineNumber,
                product.product_id,
                line.quantity,
                product.catalog_price_cents,
              ],
            );

            insertedItems.push({
              lineNumber,
              productId: product.product_id,
              productName: product.name,
              quantity: line.quantity,
              unitPricePkr: Number(
                (product.catalog_price_cents / 100).toFixed(2),
              ),
              lineTotalPkr: Number((lineCents / 100).toFixed(2)),
            });
          }

          return {
            orgId: authCtx.orgId,
            orderId,
            customerId: customer.customer_id,
            customerName: customer.name,
            orderDate: effectiveDate,
            status,
            lineCount: insertedItems.length,
            orderTotalPkr: Number((totalCents / 100).toFixed(2)),
            items: insertedItems,
          };
        });

        return {
          content: [
            {
              type: "text",
              text: `Created order ${created.orderId} (${created.status}) for ${created.customerName} on ${created.orderDate} — ${created.lineCount} line(s), total PKR ${created.orderTotalPkr}.`,
            },
          ],
          structuredContent: created,
        };
      } catch (err) {
        return toolErrorResponse(err);
      }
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
      const rows = await forTenant(authCtx, dbBinding, async (client) => {
        const params: Array<string | number> = spec.usesLimit
          ? [authCtx.orgId, limit]
          : [authCtx.orgId];
        const res = await client.query<Record<string, unknown>>(
          spec.sql,
          params,
        );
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
      const result = await forTenant(authCtx, dbBinding, async (client) => {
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
