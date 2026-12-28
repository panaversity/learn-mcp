-- Step 21 core inventory schema. Every business table is forced through tenant RLS.
DO $$ DECLARE org text; BEGIN
  FOREACH org IN ARRAY ARRAY['org-demo','org-other'] LOOP
    PERFORM set_config('app.tenant_id',org,true);
    INSERT INTO tenants (org_id) VALUES (org) ON CONFLICT (org_id) DO NOTHING;
  END LOOP;
END $$;
CREATE TABLE inventory_suppliers (
  org_id text NOT NULL REFERENCES tenants(org_id), supplier_id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160), contact_email text,
  payment_terms text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (org_id,supplier_id), UNIQUE (org_id,name)
);
CREATE TABLE inventory_products (
  org_id text NOT NULL REFERENCES tenants(org_id), product_id uuid NOT NULL DEFAULT gen_random_uuid(),
  sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 80), name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '', reorder_point integer NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id,product_id), UNIQUE (org_id,sku)
);
CREATE TABLE stock_levels (
  org_id text NOT NULL, product_id uuid NOT NULL, quantity_on_hand integer NOT NULL DEFAULT 0 CHECK (quantity_on_hand >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id,product_id),
  FOREIGN KEY (org_id,product_id) REFERENCES inventory_products(org_id,product_id)
);
CREATE TABLE stock_movements (
  org_id text NOT NULL, movement_id uuid NOT NULL DEFAULT gen_random_uuid(), product_id uuid NOT NULL,
  delta integer NOT NULL CHECK (delta <> 0), reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 240),
  actor_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id,movement_id),
  FOREIGN KEY (org_id,product_id) REFERENCES inventory_products(org_id,product_id)
);
CREATE TABLE purchase_orders (
  org_id text NOT NULL, purchase_order_id uuid NOT NULL DEFAULT gen_random_uuid(), supplier_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','sent','received','cancelled')),
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id,purchase_order_id),
  FOREIGN KEY (org_id,supplier_id) REFERENCES inventory_suppliers(org_id,supplier_id)
);
CREATE TABLE purchase_order_items (
  org_id text NOT NULL, purchase_order_id uuid NOT NULL, product_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0), unit_cost numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id,purchase_order_id,product_id),
  FOREIGN KEY (org_id,purchase_order_id) REFERENCES purchase_orders(org_id,purchase_order_id),
  FOREIGN KEY (org_id,product_id) REFERENCES inventory_products(org_id,product_id)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_suppliers','inventory_products','stock_levels','stock_movements','purchase_orders','purchase_order_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id=current_setting(''app.tenant_id'',true)) WITH CHECK (org_id=current_setting(''app.tenant_id'',true))',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO stockroom_connector',t);
  END LOOP;
END $$;
DO $$ DECLARE org text; BEGIN
  FOREACH org IN ARRAY ARRAY['org-demo','org-other'] LOOP
    PERFORM set_config('app.tenant_id',org,true);
    IF org='org-demo' THEN
      INSERT INTO inventory_suppliers (org_id,supplier_id,name,payment_terms) VALUES (org,'10000000-0000-4000-8000-000000000001','Northstar Supply','Net 30');
      INSERT INTO inventory_products (org_id,product_id,sku,name,reorder_point) VALUES (org,'10000000-0000-4000-8000-000000000002','STK-001','Demo carton',12);
      INSERT INTO stock_levels (org_id,product_id,quantity_on_hand) VALUES (org,'10000000-0000-4000-8000-000000000002',7);
    ELSE
      INSERT INTO inventory_suppliers (org_id,supplier_id,name,payment_terms) VALUES (org,'20000000-0000-4000-8000-000000000001','Harbor Wholesale','Net 15');
      INSERT INTO inventory_products (org_id,product_id,sku,name,reorder_point) VALUES (org,'20000000-0000-4000-8000-000000000002','STK-001','Other-company carton',8);
      INSERT INTO stock_levels (org_id,product_id,quantity_on_hand) VALUES (org,'20000000-0000-4000-8000-000000000002',70);
    END IF;
  END LOOP;
END $$;