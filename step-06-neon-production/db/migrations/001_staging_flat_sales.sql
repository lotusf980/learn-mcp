-- Migration 001: Load a messy 12-month sales spreadsheet into staging.flat_sales.
-- This table intentionally contains 1NF, 2NF, 3NF, update, insert, and delete
-- anomalies so later migrations and compare_designs can demonstrate why we normalize.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id INTEGER PRIMARY KEY,
  org_id TEXT NOT NULL,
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
  quantity INTEGER NOT NULL
);

INSERT INTO staging.flat_sales (
  row_id, org_id, order_id, order_date, order_status,
  customer_id, customer_name, customer_email, customer_city,
  product_id, product_name, category_name, category_description,
  catalog_price_cents, unit_price_cents, quantity
) VALUES
  -- Dec 2025 – Feb 2026 (note older Karachi city & older Rice price 320000)
  (1,  'org_demo_stockroom', 'ord_1001', '2025-12-10', 'delivered', 'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi',       'prod_oil',     'Cooking Oil 5L',        'Pantry',    'Bulk cooking oils, sugar, and pantry staples',    240000, 240000, 10),
  (2,  'org_demo_stockroom', 'ord_1001', '2025-12-10', 'delivered', 'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi',       'prod_rice',    'Basmati Rice 10kg',     'Grains',    'Wholesale rice, wheat flour, and pulses',         320000, 320000, 8),
  (3,  'org_demo_stockroom', 'ord_1002', '2025-12-22', 'delivered', 'cust_lahore', 'Lahore Mart',          'sara@lahoremart.pk',      'Lahore',        'prod_flour',   'Whole Wheat Flour 20kg','Grains',    'Wholesale rice, wheat flour, and pulses',         260000, 260000, 15),
  (4,  'org_demo_stockroom', 'ord_1003', '2026-01-08', 'delivered', 'cust_isb',    'Islamabad Grocers',    'omar@isbgrocers.pk',      'Islamabad',     'prod_tea',     'Black Tea 1kg',         'Beverages', 'Loose leaf tea, coffee, and drink mixes',         160000, 160000, 20),
  (5,  'org_demo_stockroom', 'ord_1004', '2026-01-19', 'delivered', 'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi',       'prod_sugar',   'White Sugar 50kg',      'Pantry',    'Bulk cooking oils, sugar, and pantry staples',    680000, 680000, 5),
  (6,  'org_demo_stockroom', 'ord_1005', '2026-02-04', 'delivered', 'cust_fsd',    'Faisalabad Wholesale', 'bilal@fsdwholesale.pk',   'Faisalabad',    'prod_lentils', 'Red Lentils 5kg',       'Grains',    'Wholesale rice, wheat flour, and pulses',         145000, 145000, 18),
  (7,  'org_demo_stockroom', 'ord_1006', '2026-02-17', 'delivered', 'cust_lahore', 'Lahore Mart',          'sara@lahoremart.pk',      'Lahore',        'prod_rice',    'Basmati Rice 10 kg',    'Grains',    'Wholesale rice, wheat flour, and pulses',         320000, 320000, 12),

  -- Mar – May 2026 (Karachi Foods moved to Karachi South; only new rows updated!)
  (8,  'org_demo_stockroom', 'ord_1007', '2026-03-05', 'delivered', 'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi South', 'prod_oil',     'Cooking Oil 5L',        'Pantry',    'Bulk cooking oils, sugar, and pantry staples',    245000, 245000, 14),
  (9,  'org_demo_stockroom', 'ord_1007', '2026-03-05', 'delivered', 'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi South', 'prod_carton',  'Shipping Cartons 50pk', 'Supplies',  'Packaging boxes, tape, and warehouse supplies',    95000,  95000, 10),
  (10, 'org_demo_stockroom', 'ord_1008', '2026-03-21', 'delivered', 'cust_isb',    'Islamabad Grocers',    'omar@isbgrocers.pk',      'Islamabad',     'prod_wash',    'Dishwash Liquid 5L',    'Supplies',  'Packaging boxes, tape, and warehouse supplies',   115000, 115000, 9),
  (11, 'org_demo_stockroom', 'ord_1009', '2026-04-06', 'delivered', 'cust_psh',    'Peshawar Bazaar',      'zain@peshawarbazaar.pk',  'Peshawar',      'prod_tea',     'Black Tea 1kg',         'Beverages', 'Loose leaf tea, coffee, and drink mixes',         165000, 165000, 25),
  (12, 'org_demo_stockroom', 'ord_1010', '2026-04-18', 'delivered', 'cust_lahore', 'Lahore Mart',          'sara@lahoremart.pk',      'Lahore',        'prod_sugar',   'White Sugar 50kg',      'Pantry',    'Bulk cooking oils, sugar, and pantry staples',    680000, 680000, 6),
  (13, 'org_demo_stockroom', 'ord_1011', '2026-05-03', 'delivered', 'cust_fsd',    'Faisalabad Wholesale', 'bilal@fsdwholesale.pk',   'Faisalabad',    'prod_flour',   'Whole Wheat Flour 20kg','Grains',    'Wholesale rice, wheat flour, and pulses',         265000, 265000, 20),
  (14, 'org_demo_stockroom', 'ord_1012', '2026-05-25', 'delivered', 'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi South', 'prod_rice',    'Basmati Rice 10kg',     'Grains',    'Wholesale rice, wheat flour, and pulses',         350000, 350000, 10),

  -- Jun – Aug 2026 (Rice catalog price raised to 350000; Multan Traders has only 1 order)
  (15, 'org_demo_stockroom', 'ord_1013', '2026-06-11', 'delivered', 'cust_isb',    'Islamabad Grocers',    'omar@isbgrocers.pk',      'Islamabad',     'prod_oil',     'Cooking Oil 5L',        'Pantry',    'Bulk cooking oils, sugar, and pantry staples',    245000, 245000, 12),
  (16, 'org_demo_stockroom', 'ord_1014', '2026-06-27', 'delivered', 'cust_multan', 'Multan Traders',       'hana@multantraders.pk',   'Multan',        'prod_lentils', 'Red Lentils 5kg',       'Grains',    'Wholesale rice, wheat flour, and pulses',         150000, 150000, 14),
  (17, 'org_demo_stockroom', 'ord_1015', '2026-07-09', 'delivered', 'cust_lahore', 'Lahore Mart',          'sara@lahoremart.pk',      'Lahore',        'prod_tea',     'Black Tea 1kg',         'Beverages', 'Loose leaf tea, coffee, and drink mixes',         165000, 165000, 30),
  (18, 'org_demo_stockroom', 'ord_1015', '2026-07-09', 'delivered', 'cust_lahore', 'Lahore Mart',          'sara@lahoremart.pk',      'Lahore',        'prod_wash',    'Dishwash Liquid 5L',    'Supplies',  'Packaging boxes, tape, and warehouse supplies',   115000, 115000, 8),
  (19, 'org_demo_stockroom', 'ord_1016', '2026-07-24', 'delivered', 'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi South', 'prod_sugar',   'White Sugar 50kg',      'Pantry',    'Bulk cooking oils, sugar, and pantry staples',    680000, 680000, 7),
  (20, 'org_demo_stockroom', 'ord_1017', '2026-08-12', 'delivered', 'cust_psh',    'Peshawar Bazaar',      'zain@peshawarbazaar.pk',  'Peshawar',      'prod_rice',    'Basmati Rice 10kg',     'Grains',    'Wholesale rice, wheat flour, and pulses',         350000, 350000, 16),
  (21, 'org_demo_stockroom', 'ord_1018', '2026-08-29', 'delivered', 'cust_fsd',    'Faisalabad Wholesale', 'bilal@fsdwholesale.pk',   'Faisalabad',    'prod_carton',  'Shipping Cartons 50pk', 'Supplies',  'Packaging boxes, tape, and warehouse supplies',    95000,  95000, 15),

  -- Sep – Nov 2026 (including two 1NF-violating multi-product cells on rows 29 & 30)
  (22, 'org_demo_stockroom', 'ord_1019', '2026-09-07', 'delivered', 'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi South', 'prod_oil',     'Cooking Oil 5L',        'Pantry',    'Bulk cooking oils, sugar, and pantry staples',    245000, 245000, 18),
  (23, 'org_demo_stockroom', 'ord_1020', '2026-09-20', 'delivered', 'cust_isb',    'Islamabad Grocers',    'omar@isbgrocers.pk',      'Islamabad',     'prod_flour',   'Whole Wheat Flour 20kg','Grains',    'Wholesale rice, wheat flour, and pulses',         265000, 265000, 22),
  (24, 'org_demo_stockroom', 'ord_1021', '2026-10-04', 'delivered', 'cust_lahore', 'Lahore Mart',          'sara@lahoremart.pk',      'Lahore',        'prod_rice',    'Basmati Rice 10kg',     'Grains',    'Wholesale rice, wheat flour, and pulses',         350000, 350000, 14),
  (25, 'org_demo_stockroom', 'ord_1022', '2026-10-19', 'shipped',   'cust_psh',    'Peshawar Bazaar',      'zain@peshawarbazaar.pk',  'Peshawar',      'prod_lentils', 'Red Lentils 5kg',       'Grains',    'Wholesale rice, wheat flour, and pulses',         150000, 150000, 20),
  (26, 'org_demo_stockroom', 'ord_1023', '2026-11-03', 'shipped',   'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi South', 'prod_tea',     'Black Tea 1kg',         'Beverages', 'Loose leaf tea, coffee, and drink mixes',         165000, 165000, 24),
  (27, 'org_demo_stockroom', 'ord_1024', '2026-11-15', 'confirmed', 'cust_fsd',    'Faisalabad Wholesale', 'bilal@fsdwholesale.pk',   'Faisalabad',    'prod_oil',     'Cooking Oil 5L',        'Pantry',    'Bulk cooking oils, sugar, and pantry staples',    245000, 245000, 16),
  (28, 'org_demo_stockroom', 'ord_1025', '2026-11-21', 'pending',   'cust_isb',    'Islamabad Grocers',    'omar@isbgrocers.pk',      'Islamabad',     'prod_wash',    'Dishwash Liquid 5L',    'Supplies',  'Packaging boxes, tape, and warehouse supplies',   115000, 115000, 12),
  -- Deliberate 1NF violations: multiple products packed into single comma-separated cells
  (29, 'org_demo_stockroom', 'ord_1026', '2026-11-24', 'confirmed', 'cust_kf',     'Karachi Foods',        'ali@karachifoods.pk',     'Karachi South', 'prod_oil, prod_rice',  'Cooking Oil 5L, Basmati Rice 10kg', 'Pantry, Grains',    'Mixed bundle row', 595000, 595000, 4),
  (30, 'org_demo_stockroom', 'ord_1027', '2026-11-28', 'confirmed', 'cust_lahore', 'Lahore Mart',          'sara@lahoremart.pk',      'Lahore',        'prod_tea, prod_sugar', 'Black Tea 1kg, White Sugar 50kg',   'Beverages, Pantry', 'Mixed bundle row', 845000, 845000, 3)
ON CONFLICT (row_id) DO NOTHING;
