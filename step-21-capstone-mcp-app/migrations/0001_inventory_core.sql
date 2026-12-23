-- Stockroom Inventory: normalized core schema.
-- Apply with a trusted migration role. Runtime users must not own these tables.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 160),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  sku text NOT NULL CHECK (length(trim(sku)) BETWEEN 1 AND 80),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 180),
  description text,
  unit text NOT NULL DEFAULT 'unit' CHECK (length(trim(unit)) BETWEEN 1 AND 24),
  reorder_point numeric(14, 3) NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, sku),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 180),
  email text,
  phone text,
  notes text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('receipt', 'sale', 'adjustment', 'return')),
  quantity_delta numeric(14, 3) NOT NULL CHECK (quantity_delta <> 0),
  CHECK (
    (movement_type IN ('receipt', 'return') AND quantity_delta > 0)
    OR (movement_type = 'sale' AND quantity_delta < 0)
    OR movement_type = 'adjustment'
  ),
  reference text,
  notes text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id)
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  supplier_id uuid NOT NULL,
  order_number text NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'submitted', 'partially_received', 'received', 'cancelled')),
  notes text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, order_number),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, supplier_id) REFERENCES suppliers(company_id, id)
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity_ordered numeric(14, 3) NOT NULL CHECK (quantity_ordered > 0),
  unit_cost numeric(14, 4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  quantity_received numeric(14, 3) NOT NULL DEFAULT 0
    CHECK (quantity_received >= 0 AND quantity_received <= quantity_ordered),
  FOREIGN KEY (company_id, purchase_order_id) REFERENCES purchase_orders(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id),
  UNIQUE (company_id, purchase_order_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_products_company_active ON products(company_id, active);
CREATE INDEX IF NOT EXISTS idx_suppliers_company_active ON suppliers(company_id, active);
CREATE INDEX IF NOT EXISTS idx_movements_company_product_date ON stock_movements(company_id, product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_company_status_date ON purchase_orders(company_id, status, created_at DESC);

CREATE OR REPLACE VIEW stock_balances WITH (security_invoker = true) AS
SELECT
  p.company_id, p.id AS product_id, p.sku, p.name, p.unit, p.reorder_point,
  COALESCE(SUM(sm.quantity_delta), 0)::numeric(14, 3) AS quantity_on_hand,
  (COALESCE(SUM(sm.quantity_delta), 0) <= p.reorder_point) AS needs_reorder
FROM products p
LEFT JOIN stock_movements sm
  ON sm.company_id = p.company_id AND sm.product_id = p.id
WHERE p.active = true
GROUP BY p.company_id, p.id, p.sku, p.name, p.unit, p.reorder_point;

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE companies FORCE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_items FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_companies ON companies;
CREATE POLICY tenant_companies ON companies
  USING (id = nullif(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.company_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_products ON products;
CREATE POLICY tenant_products ON products
  USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_suppliers ON suppliers;
CREATE POLICY tenant_suppliers ON suppliers
  USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_stock_movements ON stock_movements;
CREATE POLICY tenant_stock_movements ON stock_movements
  USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_purchase_orders ON purchase_orders;
CREATE POLICY tenant_purchase_orders ON purchase_orders
  USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_purchase_order_items ON purchase_order_items;
CREATE POLICY tenant_purchase_order_items ON purchase_order_items
  USING (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);
