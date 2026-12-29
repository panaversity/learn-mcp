-- Stockroom Inventory: 3NF business schema. Every business row carries org_id
-- so forced row-level security can isolate companies on shared Neon tables.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE public.suppliers (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  supplier_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  contact_email TEXT NOT NULL DEFAULT '',
  lead_time_days INTEGER NOT NULL DEFAULT 7 CHECK (lead_time_days >= 0),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id)
);

CREATE TABLE public.locations (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  location_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  PRIMARY KEY (org_id, location_id)
);

CREATE TABLE public.products (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  product_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  category TEXT NOT NULL DEFAULT 'General',
  supplier_id TEXT NOT NULL,
  unit_cost NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  reorder_point INTEGER NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  description TEXT NOT NULL DEFAULT '',
  description_embedding vector(1024),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.suppliers (org_id, supplier_id)
);

CREATE TABLE public.stock_levels (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  product_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  on_hand INTEGER NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id, location_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id),
  FOREIGN KEY (org_id, location_id) REFERENCES public.locations (org_id, location_id)
);

CREATE TABLE public.stock_movements (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  movement_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  delta INTEGER NOT NULL CHECK (delta <> 0),
  reason TEXT NOT NULL CHECK (reason IN ('receipt', 'sale', 'adjustment', 'write_off', 'transfer')),
  note TEXT NOT NULL DEFAULT '',
  actor_user_id TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id),
  FOREIGN KEY (org_id, location_id) REFERENCES public.locations (org_id, location_id)
);

CREATE TABLE public.purchase_orders (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  po_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'pending_approval', 'approved', 'received', 'cancelled')),
  total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  created_by TEXT NOT NULL,
  approved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, po_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.suppliers (org_id, supplier_id)
);

CREATE TABLE public.purchase_order_lines (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  po_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES public.purchase_orders (org_id, po_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

CREATE TABLE public.company_settings (
  org_id TEXT PRIMARY KEY CHECK (length(trim(org_id)) > 0),
  approval_threshold NUMERIC(12, 2) NOT NULL DEFAULT 5000 CHECK (approval_threshold >= 0),
  timezone TEXT NOT NULL DEFAULT 'UTC',
  low_stock_policy TEXT NOT NULL DEFAULT 'reorder_point'
    CHECK (low_stock_policy IN ('reorder_point', 'min_max', 'manual')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.audit_log (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  audit_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  outcome TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS products_org_supplier_idx ON public.products (org_id, supplier_id);
CREATE INDEX IF NOT EXISTS stock_levels_org_product_idx ON public.stock_levels (org_id, product_id);
CREATE INDEX IF NOT EXISTS stock_movements_org_occurred_at_idx
  ON public.stock_movements (org_id, occurred_at DESC, movement_id DESC);
CREATE INDEX IF NOT EXISTS purchase_orders_org_created_at_idx
  ON public.purchase_orders (org_id, created_at DESC, po_id DESC);
CREATE INDEX IF NOT EXISTS audit_log_org_created_at_idx
  ON public.audit_log (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw_idx
  ON public.products USING hnsw (description_embedding vector_cosine_ops);
