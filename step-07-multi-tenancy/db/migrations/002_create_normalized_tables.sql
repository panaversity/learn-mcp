-- Migration 002: Normalize staging.flat_sales into 5 tables (1NF -> 2NF -> 3NF)
--
-- 1NF: Eliminate repeating groups / multi-valued attributes.
--   Problem: flat_sales.product_name holds "Mouse Sem Fio, Cabo HDMI" and
--   category holds "Electronics,Accessories" on order 37 — two products in one cell.
--   Fix: one row per (order, product) in order_items.
--
-- 2NF: Eliminate partial dependencies on a composite key.
--   Problem: PK is (org_id, order_id). customer_name/email/city depend only on the
--   customer; product_name/category/unit_price depend only on the product.
--   Fix: customers, products, categories get their own tables; orders holds only
--   order-level facts; order_items holds only line-level facts.
--
-- 3NF: Eliminate transitive dependencies.
--   Problem: category depends on product_name, not on the key directly.
--   Fix: categories is its own table; products references it by FK.
--
-- unit_price is deliberately COPIED onto order_items: it captures the price at
-- the moment of sale. products.current_price can change later (discounts,
-- inflation) without rewriting history. This is a controlled denormalization.
--
-- Every PK and FK includes org_id (book lesson 19.7) so no row can point at
-- another company's row. RLS policies use current_setting('app.tenant_id').

-- ---- customers ----
CREATE TABLE IF NOT EXISTS customers (
  org_id TEXT NOT NULL,
  customer_id BIGSERIAL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

-- ---- categories ----
CREATE TABLE IF NOT EXISTS categories (
  org_id TEXT NOT NULL,
  category_id BIGSERIAL,
  name TEXT NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

-- ---- products ----
CREATE TABLE IF NOT EXISTS products (
  org_id TEXT NOT NULL,
  product_id BIGSERIAL,
  name TEXT NOT NULL,
  category_id BIGINT NOT NULL,
  current_price NUMERIC(10,2) NOT NULL CHECK (current_price >= 0),
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id),
  UNIQUE (org_id, name)
);

-- ---- orders ----
CREATE TABLE IF NOT EXISTS orders (
  org_id TEXT NOT NULL,
  order_id BIGINT NOT NULL,
  customer_id BIGINT NOT NULL,
  order_date TIMESTAMP NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

-- ---- order_items ----
CREATE TABLE IF NOT EXISTS order_items (
  org_id TEXT NOT NULL,
  order_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

INSERT INTO organizations (org_id, name, tier, region)
VALUES ('STOCKROOM', 'Stockroom (demo)', 'shared', 'Pakistan')
ON CONFLICT (org_id) DO NOTHING;

-- ---- Seed from staging.flat_sales for the demo company 'STOCKROOM' ----
-- Only the demo company; each learner copies into their own company via scripts/seed.mjs

-- Customers (distinct by email within the org)
INSERT INTO customers (org_id, name, email, city)
SELECT DISTINCT 'STOCKROOM', customer_name, customer_email, customer_city
FROM staging.flat_sales
WHERE org_id = 'STOCKROOM'
ON CONFLICT (org_id, email) DO NOTHING;

-- Categories
INSERT INTO categories (org_id, name)
SELECT DISTINCT 'STOCKROOM', category
FROM staging.flat_sales
WHERE org_id = 'STOCKROOM'
ON CONFLICT (org_id, name) DO NOTHING;

-- Products (one per distinct product name; category looked up)
INSERT INTO products (org_id, name, category_id, current_price)
SELECT DISTINCT ON (fs.product_name)
  'STOCKROOM', fs.product_name, c.category_id, fs.unit_price
FROM staging.flat_sales fs
JOIN categories c ON c.org_id = 'STOCKROOM' AND c.name = fs.category
WHERE fs.org_id = 'STOCKROOM'
  AND fs.product_name NOT LIKE '%,%'
ON CONFLICT (org_id, name) DO NOTHING;

-- Orders (one per distinct order_id)
INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT DISTINCT ON (fs.order_id)
  'STOCKROOM', fs.order_id,
  (SELECT cu.customer_id FROM customers cu WHERE cu.org_id = 'STOCKROOM' AND cu.email = fs.customer_email),
  fs.order_date
FROM staging.flat_sales fs
WHERE fs.org_id = 'STOCKROOM'
  AND fs.product_name NOT LIKE '%,%'
ON CONFLICT (org_id, order_id) DO NOTHING;

-- Order items (one row per order line; skip the comma-separated anomaly rows)
INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT
  'STOCKROOM', fs.order_id,
  (SELECT p.product_id FROM products p WHERE p.org_id = 'STOCKROOM' AND p.name = fs.product_name),
  fs.quantity, fs.unit_price
FROM staging.flat_sales fs
WHERE fs.org_id = 'STOCKROOM'
  AND fs.product_name NOT LIKE '%,%'
ON CONFLICT (org_id, order_id, product_id) DO NOTHING;

-- ---- Row-level security (step 6 hardens; these are the base policies) ----
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_customers ON customers
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation_categories ON categories
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation_products ON products
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation_orders ON orders
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation_order_items ON order_items
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
