# Step 06 — Production Data Tools, Hyperdrive & Forced Row-Level Security

Live MCP URL: `https://learn-mcp-step-06.lotusf980-learnmcp.workers.dev/mcp`

## What Was Built

- **Cloudflare CLI (`cf` 1.1.0) + Vite Plugin 2.0:** Migrated configuration to typed [`cloudflare.config.ts`](cloudflare.config.ts) and [`vite.config.ts`](vite.config.ts) with `@cloudflare/vitest-plugin` reading `config: true`.
- **Cloudflare Hyperdrive + Dual Neon Branches:**
  - Production Worker connects to the `step-06` Neon production branch via `env.HYPERDRIVE` with **query caching disabled** (`"caching": { "disabled": true }`), because Hyperdrive's cache keys on SQL query text rather than transaction-scoped `app.tenant_id`.
  - Local development (`npm run dev` / `cf dev`) reads `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from `.dev.vars` pointed at your `step-06-dev` Neon branch.
- **Least-Privilege Role & Forced RLS ([`005_connector_role_and_rls.sql`](db/migrations/005_connector_role_and_rls.sql)):**
  - Creates `stockroom_connector` in SQL with `LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOSUPERUSER` (not in Neon Console, which joins `neon_superuser` and grants `BYPASSRLS`).
  - Enables and **FORCE**s Row-Level Security (`FORCE ROW LEVEL SECURITY`) on all 10 business and staging tables (`public.customers`, `categories`, `products`, `orders`, `order_items`, and `staging.*`) with `FOR ALL` policies for every role (`USING` and `WITH CHECK` both requiring `org_id = current_setting('app.tenant_id', true)`), failing closed when no tenant is set.
  - Closes Lesson 19.10 gaps: revokes `CREATE` on schemas, revokes `TRUNCATE` from both connector and owner, keeps `schema_migrations` hidden from connector, forbids `SECURITY DEFINER` functions and non-`security_invoker` views, and excludes row data from error logs.
- **Transaction-Scoped Tenant Gateway ([`src/db.ts`](src/db.ts)):**
  - All tools call `forTenant(authCtx, dbBinding, fn)`, which opens a transaction, executes `SELECT set_config('app.tenant_id', $1, true)` using the verified OAuth token's `orgId`, runs all queries, and commits (or rolls back on error).
- **Production MCP Tools ([`src/sales-tools.ts`](src/sales-tools.ts)):**
  - `list_orders` — date range, `customerId`, `productId`, `status` filters + base64url keyset cursor pagination (`limit` 1–50) to stay within model context limits.
  - `get_sales_summary` — aggregates non-cancelled revenue by `month`, `product`, or `customer` with compact totals.
  - `create_order` — strict Zod validation, atomic multi-table transaction inserting `orders` + `order_items`, copying `products.catalog_price_cents` into `unit_price_cents`, returning identical `"not found"` errors whether an ID is missing or owned by another company.
  - Step 05 tools (`describe_schema`, `answer_business_question`, `compare_designs`) updated to run through `forTenant` and fixed composite FK ordering.

---

## Lesson 19.12: Data Matrix & Planted Bugs — Which Check Catches Which Bug

| Planted Bug | Caught by Data Matrix (`npm run db:verify-rls`)? | Caught by Query/Static Guard (`src/query-guard.ts`)? | Why |
| --- | --- | --- | --- |
| **1. Policy with `WITH CHECK (true)`** | **Yes** | No | When Org B attempts an `INSERT` tagged with `orgA`, `WITH CHECK (true)` lets the cross-tenant write succeed, failing the matrix assertion. |
| **2. Query outside `forTenant(...)`** | **Yes** | **Yes** | Without `set_config('app.tenant_id', $1, true)`, `current_setting(..., true)` is `NULL`, so RLS fails closed (0 rows returned instead of Org A's data); boundary check also catches direct `pg.Client` imports. |
| **3. Tool SQL omits `WHERE org_id = $1`** | **No** | **Yes** | Forced RLS still filters the connector's query in Postgres so the data matrix sees no leak; [`src/query-guard.ts`](src/query-guard.ts) catches it by checking every business SQL statement for an explicit `org_id` filter. |

---

## Setup & Deployment Configuration

- **Neon branches:** `step-06` (production, `ep-odd-feather-beqte1r3-pooler.c-9.us-east-2.aws.neon.tech`) and `step-06-dev` (development, `ep-solitary-sky-bezumv0g-pooler.c-9.us-east-2.aws.neon.tech`), both migrated (`001`–`005`) with `stockroom_connector` (`NOBYPASSRLS`) and seeded for `org_4df5ae6b1ed8`.
- **Cloudflare D1 Auth DB:** `learn-mcp-step-06-auth` (`d78a81c1-4511-4597-b95f-947b89fe215b`) configured in [`cloudflare.config.ts`](cloudflare.config.ts) with `migrations/0001_better_auth.sql`.
- **Cloudflare Hyperdrive:** `learn-mcp-step-06-db` (`edd036e9db8f4cf6bbce9e921680c7d6`) bound as `HYPERDRIVE`, pointing to Neon production `neondb` as `stockroom_connector` with `"caching": { "disabled": true }` and `sslmode: "require"`.
- **Deployed Worker:** `https://learn-mcp-step-06.lotusf980-learnmcp.workers.dev` (`GET /` confirms `"hyperdriveBound": true`; OAuth discovery & `/mcp` return `200`/`401` as expected).

---

## Verification & MCP Testing Results

- **Live RLS & Data Matrix (`npm run db:verify-rls`):** All 5 checks passed against Neon (`stockroom_connector` `rolbypassrls = false`, `ENABLE` + `FORCE ROW LEVEL SECURITY` on all 10 tables, `TRUNCATE` / `SECURITY DEFINER` / unsafe view gaps closed, cross-tenant Data Matrix & fail-closed checks passed, and planted `WITH CHECK (true)` bug caught).
- **Worker Runtime Checks:** `cf workers types`, `npx tsc --noEmit`, `npm test` (6/6 passing in `workerd`), and `npm run build` (`cf build`) passed.
- **Cross-Client Testing (Claude & ChatGPT):**
  - Connected `https://learn-mcp-step-06.lotusf980-learnmcp.workers.dev/mcp` in **Claude** (`claude.png`, `claude chat.png`, `claudechat2.png`) and **ChatGPT** (`chat gpt.png`, `chatgpt chat.png`).
  - Verified `list_orders` returned all 27 seeded orders (PKR 993,400) for company `org_4df5ae6b1ed8` in both clients.

### Prompts Used

1. *"List all orders for my organization and use cursor pagination if more results are available."*
2. *"Give me a sales summary grouped by product and tell me which customer spent the most overall."*
3. *"Create a confirmed order for customer `cust_kf` with 3 units of `prod_oil` and 2 units of `prod_rice`, then show the newly created order in `list_orders`."*

---

## Reflection

- **What I learned:** Hyperdrive pools short-lived Worker requests cleanly without exhausting Neon connections when query caching is disabled; `FORCE ROW LEVEL SECURITY` combined with a SQL-created `NOBYPASSRLS` connector role and transaction-local `set_config('app.tenant_id', $1, true)` ensures even a missing `WHERE` filter fails closed.
- **What was hard and how I got past it:** Creating the Hyperdrive configuration from Windows PowerShell via `npx cf hyperdrive create --body (Get-Content .\hyperdrive.json -Raw)` failed silently due to PowerShell/`cmd.exe` multiline quote handling, and an earlier credential mismatch caused API error `2013`. Passing minified JSON directly to `cf` with the verified `stockroom_connector` credentials resolved it, verified via `cf hyperdrive list` and `npm run db:verify-rls`.
- **What I will learn next on my own:** Multi-tenant architecture in Step 07 — routing between shared RLS tables and dedicated Neon enterprise databases under a single tenant resolver.
