-- Migration 005: Least-privilege connector role + Forced Row-Level Security (RLS)
-- Covers Step 06 / Agent Factory lessons 19.8, 19.9, 19.10:
--   1. Create `stockroom_connector` in SQL with NOBYPASSRLS (never via Neon Console).
--   2. Enable AND FORCE Row-Level Security on every business/staging table with
--      policies applied to ALL roles (fail-closed when app.tenant_id is unset).
--   3. Prevent TRUNCATE (even for owner), schema DDL, SECURITY DEFINER, and
--      unprotected views.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  ELSE
    ALTER ROLE stockroom_connector WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END
$$;

-- Sequence so RLS-scoped seeding into staging.flat_sales never collides on row_id PK.
CREATE SEQUENCE IF NOT EXISTS staging.flat_sales_row_id_seq;
SELECT setval(
  'staging.flat_sales_row_id_seq',
  COALESCE((SELECT MAX(row_id) FROM staging.flat_sales), 0) + 1,
  false
);

-- Fast keyset pagination index for list_orders.
CREATE INDEX IF NOT EXISTS orders_org_date_id_idx
  ON public.orders (org_id, order_date DESC, order_id DESC);

-- Lock down schemas and tables to least privilege.
REVOKE CREATE ON SCHEMA public FROM PUBLIC, stockroom_connector;
REVOKE CREATE ON SCHEMA staging FROM PUBLIC, stockroom_connector;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, stockroom_connector;
REVOKE ALL ON ALL TABLES IN SCHEMA staging FROM PUBLIC, stockroom_connector;

GRANT USAGE ON SCHEMA public TO stockroom_connector;
GRANT USAGE ON SCHEMA staging TO stockroom_connector;

-- Connector can read/write only the 3NF business tables (no DDL, no schema_migrations).
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items
TO stockroom_connector;

-- Connector can read staging.flat_sales for compare_designs / describe_schema.
GRANT SELECT ON staging.flat_sales TO stockroom_connector;
GRANT USAGE, SELECT ON SEQUENCE staging.flat_sales_row_id_seq TO stockroom_connector;

-- Close the TRUNCATE gap (RLS policies do not govern TRUNCATE).
REVOKE TRUNCATE ON TABLE
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items,
  staging.flat_sales,
  staging.sales_1nf,
  staging.orders_2nf,
  staging.products_2nf,
  staging.order_items_2nf
FROM CURRENT_USER, PUBLIC, stockroom_connector;

-- Enable AND FORCE row-level security on every business and staging table,
-- applying the same policy to ALL roles (including the table owner).
DO $$
DECLARE
  tbl TEXT;
  protected_tables TEXT[] := ARRAY[
    'public.customers',
    'public.categories',
    'public.products',
    'public.orders',
    'public.order_items',
    'staging.flat_sales',
    'staging.sales_1nf',
    'staging.orders_2nf',
    'staging.products_2nf',
    'staging.order_items_2nf'
  ];
BEGIN
  FOREACH tbl IN ARRAY protected_tables
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s FOR ALL USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      tbl
    );
  END LOOP;
END
$$;
