-- Migration 002: First Normal Form (1NF)
-- Rule: Every cell must hold a single atomic value, with no repeating or
-- comma-separated groups, and every table must have a primary key.
-- Violation fixed: staging.flat_sales rows 29 and 30 pack two products into
-- product_id, product_name, and category_name ("Cooking Oil 5L, Basmati Rice 10kg").

CREATE TABLE IF NOT EXISTS staging.sales_1nf (
  org_id TEXT NOT NULL,
  line_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_description TEXT NOT NULL,
  catalog_price_cents INTEGER NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  PRIMARY KEY (org_id, line_id)
);

INSERT INTO staging.sales_1nf (
  org_id, line_id, order_id, order_date, order_status,
  customer_id, customer_name, customer_email, customer_city,
  product_id, product_name, category_name, category_description,
  catalog_price_cents, unit_price_cents, quantity
)
SELECT
  f.org_id,
  f.row_id || ':' || u.item_pos AS line_id,
  f.order_id,
  f.order_date,
  f.order_status,
  f.customer_id,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  trim(u.p_id) AS product_id,
  CASE trim(u.p_id)
    WHEN 'prod_rice' THEN 'Basmati Rice 10kg'
    ELSE trim(u.p_name)
  END AS product_name,
  trim(u.c_name) AS category_name,
  CASE trim(u.c_name)
    WHEN 'Pantry' THEN 'Bulk cooking oils, sugar, and pantry staples'
    WHEN 'Grains' THEN 'Wholesale rice, wheat flour, and pulses'
    WHEN 'Beverages' THEN 'Loose leaf tea, coffee, and drink mixes'
    WHEN 'Supplies' THEN 'Packaging boxes, tape, and warehouse supplies'
    ELSE f.category_description
  END AS category_description,
  CASE
    WHEN position(',' IN f.product_id) = 0 THEN f.catalog_price_cents
    WHEN trim(u.p_id) = 'prod_oil' THEN 245000
    WHEN trim(u.p_id) = 'prod_rice' THEN 350000
    WHEN trim(u.p_id) = 'prod_tea' THEN 165000
    WHEN trim(u.p_id) = 'prod_sugar' THEN 680000
    ELSE f.catalog_price_cents
  END AS catalog_price_cents,
  CASE
    WHEN position(',' IN f.product_id) = 0 THEN f.unit_price_cents
    WHEN trim(u.p_id) = 'prod_oil' THEN 245000
    WHEN trim(u.p_id) = 'prod_rice' THEN 350000
    WHEN trim(u.p_id) = 'prod_tea' THEN 165000
    WHEN trim(u.p_id) = 'prod_sugar' THEN 680000
    ELSE f.unit_price_cents
  END AS unit_price_cents,
  f.quantity
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_id, ', '),
  string_to_array(f.product_name, ', '),
  string_to_array(f.category_name, ', ')
) WITH ORDINALITY AS u(p_id, p_name, c_name, item_pos)
ON CONFLICT (org_id, line_id) DO NOTHING;
