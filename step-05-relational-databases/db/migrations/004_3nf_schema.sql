-- Migration 004: Third Normal Form (3NF) + Multi-Tenant Production Keys
-- Rule: Must be in 2NF and have no transitive dependencies—no non-key column
-- may depend on another non-key column.
-- Violations fixed:
--   - In staging.orders_2nf, customer_name, customer_email, and customer_city
--     depend on customer_id (not order_id) -> moved to public.customers.
--   - In staging.products_2nf, category_description depends on category_name
--     (not product_id) -> moved to public.categories.
-- Multi-tenant rule (lesson 19.7): org_id is part of every PRIMARY KEY and every
-- FOREIGN KEY so no tenant row can ever reference another company's row.
-- Copy on purpose: order_items.unit_price_cents preserves the exact sale price.

CREATE TABLE IF NOT EXISTS public.customers (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  email TEXT NOT NULL CHECK (position('@' IN email) > 1),
  city TEXT NOT NULL CHECK (length(trim(city)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS public.categories (
  org_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  description TEXT NOT NULL CHECK (length(trim(description)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS public.products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  sku TEXT NOT NULL CHECK (length(trim(sku)) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  catalog_price_cents INTEGER NOT NULL CHECK (catalog_price_cents > 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, category_id)
    REFERENCES public.categories (org_id, category_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'shipped', 'delivered', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES public.customers (org_id, customer_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, order_id)
    ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id)
    REFERENCES public.products (org_id, product_id)
    ON DELETE RESTRICT
);

-- Load deduplicated customers (picking each customer's latest canonical city).
INSERT INTO public.customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_id)
  org_id, customer_id, customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_id, order_date DESC, order_id DESC
ON CONFLICT (org_id, customer_id) DO NOTHING;

-- Load unique categories.
INSERT INTO public.categories (org_id, category_id, name, description)
SELECT DISTINCT ON (org_id, category_name)
  org_id,
  'cat_' || lower(regexp_replace(category_name, '[^a-zA-Z0-9]+', '_', 'g')) AS category_id,
  category_name,
  category_description
FROM staging.products_2nf
ORDER BY org_id, category_name
ON CONFLICT (org_id, category_id) DO NOTHING;

-- Load products pointing to their normalized category_id.
INSERT INTO public.products (org_id, product_id, category_id, sku, name, catalog_price_cents)
SELECT
  p.org_id,
  p.product_id,
  c.category_id,
  upper(replace(p.product_id, 'prod_', 'SKU-')) AS sku,
  p.product_name,
  p.catalog_price_cents
FROM staging.products_2nf p
INNER JOIN public.categories c
  ON c.org_id = p.org_id AND c.name = p.category_name
ON CONFLICT (org_id, product_id) DO NOTHING;

-- Load orders pointing to customers.
INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
SELECT
  org_id, order_id, customer_id, order_date, order_status
FROM staging.orders_2nf
ON CONFLICT (org_id, order_id) DO NOTHING;

-- Load order_items keeping historical unit_price_cents intact.
INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
SELECT
  org_id, order_id, line_number, product_id, quantity, unit_price_cents
FROM staging.order_items_2nf
ON CONFLICT (org_id, order_id, line_number) DO NOTHING;
