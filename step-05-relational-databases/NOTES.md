# Step 05 — Relational Databases & Schema Design Notes

Live MCP URL: `https://learn-mcp-step-05.lotusf980-learnmcp.workers.dev/mcp`

## What Was Built

- **Remote MCP server (`learn-mcp-step-05`)** on Cloudflare Workers with Better Auth + D1 (`learn-mcp-step-05-auth`) and personal-company tenancy, upgraded from KV notes (Steps 02–04) to Stockroom's **Neon serverless Postgres** sales database via `node-postgres` (`pg`).
- **Four numbered SQL migrations** in [`db/migrations/`](db/migrations):
  1. `001_staging_flat_sales.sql` — unnormalized `staging.flat_sales` flat table demonstrating multi-item comma-separated cells, update, insert, and delete anomalies.
  2. `002_1nf_atomic_order_lines.sql` — **1NF** `staging.sales_1nf` (atomic values, one item per row, composite PK `(org_id, line_id)`).
  3. `003_2nf_products_and_lines.sql` — **2NF** `staging.orders_2nf`, `staging.products_2nf`, `staging.order_items_2nf` (removes partial dependencies on composite key; keeps `unit_price_cents` on order items so historical line prices stay intact when catalog prices change).
  4. `004_3nf_schema.sql` — **3NF** production schema (`public.customers`, `public.categories`, `public.products`, `public.orders`, `public.order_items`) with `org_id` in every primary key, composite foreign keys `(org_id, ...)` referencing parent tables, `CHECK` constraints, and `UNIQUE` constraints.
- **Migration runner & seed script**: [`scripts/migrate.ts`](scripts/migrate.ts) (`schema_migrations` tracking) and [`scripts/seed-org.ts`](scripts/seed-org.ts) (clones the demo dataset into any signed-in `org_id` with `ON CONFLICT DO NOTHING`).
- **Three read-only MCP tools** in [`src/sales-tools.ts`](src/sales-tools.ts):
  - `describe_schema` — inspects 3NF tables, columns, primary/foreign keys, constraints, and row counts (using `pg_catalog` / `information_schema`, optionally including `staging.flat_sales`).
  - `answer_business_question` — executes 10 named, parameterized, tenant-scoped SQL questions (`monthly_revenue`, `top_products`, `best_customers`, `revenue_by_city`, `category_breakdown`, `order_status_summary`, `average_order_value`, `price_drift_check`, `repeat_customers`, `recent_orders`) instead of accepting raw SQL from the model.
  - `compare_designs` — contrasts `staging.flat_sales` against the 3NF tables across 4 design checks (`customer_city_consistency`, `product_price_consistency`, `multi_item_cell_count`, `monthly_revenue_accuracy`).

---

## Normalization Walkthrough (0NF -> 1NF -> 2NF -> 3NF)

### 1. Staging Flat Table (`staging.flat_sales`) & Anomalies

`staging.flat_sales` mixes orders, customers, categories, and comma-separated products in one table:

- **1NF violation:** Multi-item rows pack two products into comma-separated `product_id`, `product_name`, and `category_name` values (e.g. `'Cooking Oil 5L, Basmati Rice 10kg'`), making SQL `SUM(quantity * unit_price_cents)` or per-SKU filtering brittle without splitting strings.
- **Update anomaly:** Customer `Karachi Foods` (`cust_kf`) shows `'Karachi'` on early orders (`ord_1001`, `ord_1004`) and `'Karachi South'` on later orders (`ord_1007`), because customer address was copied onto every order row instead of updated in one table:
  ```sql
  SELECT customer_id, customer_name, ARRAY_AGG(DISTINCT customer_city) AS cities
  FROM staging.flat_sales
  WHERE org_id = $1
  GROUP BY customer_id, customer_name
  HAVING COUNT(DISTINCT customer_city) > 1;
  ```
- **Insert anomaly:** You cannot register a new category or product before an order occurs unless you invent placeholder orders.
- **Delete anomaly:** Deleting all orders for `'Dishwash Liquid 5L'` (`prod_wash`) or `'Whole Wheat Flour 20kg'` would erase product and pricing history along with the order.

### 2. First Normal Form (`staging.sales_1nf`)

Splits comma-separated line items using `unnest(string_to_array(...))` into one atomic row per `(org_id, line_id)`. Every column holds a single scalar value. Customer and product metadata still repeat on every line item.

### 3. Second Normal Form (`staging.orders_2nf`, `staging.products_2nf`, `staging.order_items_2nf`)

Removes partial dependencies on composite keys:
- Order-level columns (`order_date`, `order_status`, `customer_*`) move to `staging.orders_2nf`.
- Product-level columns (`product_name`, `category_name`, `category_description`, `catalog_price_cents`) move to `staging.products_2nf`.
- `staging.order_items_2nf` keeps `unit_price_cents` **on purpose**: price charged at checkout is a fact of the *(order, line)*, not just the product's current catalog price. If `Basmati Rice 10kg` rises from `320000` to `350000` cents (Rs 3,200 to Rs 3,500), past invoices must stay accurate.

### 4. Third Normal Form (Public Tables: `categories`, `customers`, `products`, `orders`, `order_items`)

Removes transitive dependencies:
- `customer_name`, `customer_email`, `customer_city` depend on `(org_id, customer_id)`, not on `(org_id, order_id)` -> extracted to `customers`.
- `category_name` moves to `categories`; `products` references `categories` via composite FK `(org_id, category_id)`.
- Every table uses `(org_id, ...)` as its primary key so every composite FK `(org_id, ref_id)` guarantees at the database level that an order in Org A can never reference a customer or product in Org B.

```mermaid
erDiagram
    categories {
        text org_id PK
        text category_id PK
        text name UK
        text description
    }
    customers {
        text org_id PK
        text customer_id PK
        text name
        text email UK
        text city
        timestamptz created_at
    }
    products {
        text org_id PK
        text product_id PK
        text category_id FK
        text sku UK
        text name
        integer catalog_price_cents
        boolean is_active
        timestamptz created_at
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
        text status
        timestamptz created_at
    }
    order_items {
        text org_id PK
        text order_id PK,FK
        integer line_number PK
        text product_id FK
        integer quantity
        integer unit_price_cents
    }

    categories ||--o{ products : "has (org_id, category_id)"
    customers ||--o{ orders : "places (org_id, customer_id)"
    orders ||--|{ order_items : "contains (org_id, order_id)"
    products ||--o{ order_items : "sold in (org_id, product_id)"
```

---

## Commands to Run (Neon, D1 & Cloudflare Workers)

```powershell
# 1. Neon branch setup (Neon Console -> Project -> Branches):
#    Create branch `step-05` from `main` (and optional `dev` branch for local tests)
#    Put the direct/pooler connection string in .dev.vars as DATABASE_URL=...

# 2. Run SQL migrations & verify Neon tables
npm run db:migrate

# 3. Create step-05 D1 auth DB & update database_id in wrangler.jsonc
npx wrangler d1 create learn-mcp-step-05-auth
npx wrangler d1 migrations apply learn-mcp-step-05-auth --local
npx wrangler d1 migrations apply learn-mcp-step-05-auth --remote

# 4. Upload Worker secrets
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put DATABASE_URL

# 5. Deploy Worker
npm run deploy

# 6. Sign in at https://learn-mcp-step-05.lotusf980-learnmcp.workers.dev/account
#    Copy your org_id from the account page, then seed your company rows in Neon:
npm run db:seed -- --org <your-org-id>
```

---

## Cross-Client Verification Prompts (Claude & ChatGPT)

Run these 5 prompts after connecting `https://learn-mcp-step-05.lotusf980-learnmcp.workers.dev/mcp` and saving `claude.png` / `chatgpt.png`:

1. **Inspect schema:** *"Describe Stockroom's 3NF sales database schema (include staging so we can see how it compares)."*
2. **Monthly revenue:** *"What was our monthly revenue across shipped and paid orders?"*
3. **Top products:** *"Show me the top selling products by revenue and units sold."*
4. **Price drift check:** *"Check whether any products have historical order line prices that differ from their current catalog price."*
5. **Anomaly proof:** *"Show me the customer city inconsistency in the flat staging table versus the 3NF customers table."*

---

## Verification Status

- `npm run typecheck` (`wrangler types && tsc`) and `npm test` (Cloudflare Workers Vitest suite for D1 auth/OAuth PKCE, Zod input validation, membership checks, CIMD redirect protection, and `db/migrations/*.sql` structural/constraint verification).
- Live Neon Postgres verification runs via `npm run db:migrate` and `npm run db:seed -- --org <your-org-id>` against your Neon `step-05` branch.

---

## Reflection

- **What I learned:** Normalized 3NF tables with composite `(org_id, id)` primary and foreign keys prevent cross-tenant foreign key leaks and eliminate flat-table update, insert, and delete anomalies; keeping `unit_price_cents` on `order_items` preserves historical invoice accuracy; fixed parameterized SQL queries keyed by a Zod enum give the model reliable analytical answers without opening SQL injection or raw-table exfiltration paths.
- **What was hard and how I got past it:** *(Add your personal experience after deploying to Neon, running `db:seed` for your org, and testing in Claude & ChatGPT — include screenshots `claude.png` and `chatgpt.png`.)*
- **What I will learn next on my own:** Moving from direct `pg` connections per request to Hyperdrive connection pooling, keyset pagination, multi-statement write transactions, and Postgres row-level security (`RLS`) in Step 06.
