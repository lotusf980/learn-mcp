-- Migration 003: Second Normal Form (2NF)
-- Rule: Must be in 1NF and have no partial dependencies—every non-key column
-- must depend on the WHOLE composite key (org_id, order_id, line_number).
-- Violations fixed:
--   - order_date, order_status, customer_* depend only on (org_id, order_id),
--     so they move to staging.orders_2nf.
--   - product_name, category_name, category_description, catalog_price_cents
--     depend only on (org_id, product_id), so they move to staging.products_2nf.
-- Deliberate copy on purpose: unit_price_cents stays on staging.order_items_2nf
-- so historical sale prices never mutate when catalog_price_cents changes later.

CREATE TABLE IF NOT EXISTS staging.orders_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE IF NOT EXISTS staging.products_2nf (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_description TEXT NOT NULL,
  catalog_price_cents INTEGER NOT NULL,
  PRIMARY KEY (org_id, product_id)
);

CREATE TABLE IF NOT EXISTS staging.order_items_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_number INTEGER NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  PRIMARY KEY (org_id, order_id, line_number)
);

INSERT INTO staging.orders_2nf (
  org_id, order_id, order_date, order_status,
  customer_id, customer_name, customer_email, customer_city
)
SELECT DISTINCT ON (org_id, order_id)
  org_id, order_id, order_date, order_status,
  customer_id, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY org_id, order_id, order_date DESC, line_id DESC
ON CONFLICT (org_id, order_id) DO NOTHING;

INSERT INTO staging.products_2nf (
  org_id, product_id, product_name, category_name, category_description, catalog_price_cents
)
SELECT DISTINCT ON (org_id, product_id)
  org_id, product_id, product_name, category_name, category_description, catalog_price_cents
FROM staging.sales_1nf
ORDER BY org_id, product_id, order_date DESC, line_id DESC
ON CONFLICT (org_id, product_id) DO NOTHING;

INSERT INTO staging.order_items_2nf (
  org_id, order_id, line_number, product_id, quantity, unit_price_cents
)
SELECT
  org_id,
  order_id,
  ROW_NUMBER() OVER (PARTITION BY org_id, order_id ORDER BY line_id) AS line_number,
  product_id,
  quantity,
  unit_price_cents
FROM staging.sales_1nf
ON CONFLICT (org_id, order_id, line_number) DO NOTHING;
