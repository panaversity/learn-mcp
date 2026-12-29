ALTER TABLE public.suppliers
  ADD COLUMN IF NOT EXISTS payment_terms text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS return_terms text NOT NULL DEFAULT '';

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS reorder_qty integer NOT NULL DEFAULT 0 CHECK (reorder_qty >= 0);

ALTER TABLE public.purchase_orders
  DROP CONSTRAINT IF EXISTS purchase_orders_status_check;
ALTER TABLE public.purchase_orders
  ADD CONSTRAINT purchase_orders_status_check
  CHECK (status IN ('draft', 'pending_approval', 'approved', 'sent', 'received', 'cancelled'));

ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS po_number text,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS received_at timestamptz,
  ADD COLUMN IF NOT EXISTS expected_at timestamptz,
  ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS approval_run_id text,
  ADD COLUMN IF NOT EXISTS approval_error text,
  ADD COLUMN IF NOT EXISTS reminder_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_reminder_at timestamptz,
  ADD COLUMN IF NOT EXISTS status_history jsonb NOT NULL DEFAULT '[]'::jsonb;

UPDATE public.purchase_orders
SET po_number = 'PO-' || upper(substr(md5(po_id), 1, 8))
WHERE po_number IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS purchase_orders_org_po_number_idx
  ON public.purchase_orders (org_id, po_number);

ALTER TABLE public.audit_log ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.audit_log
  ADD COLUMN IF NOT EXISTS action text,
  ADD COLUMN IF NOT EXISTS target_type text,
  ADD COLUMN IF NOT EXISTS target_id text,
  ADD COLUMN IF NOT EXISTS detail jsonb;

CREATE TABLE IF NOT EXISTS public.company_playbook (
  org_id text PRIMARY KEY CHECK (length(trim(org_id)) > 0),
  content text NOT NULL DEFAULT '' CHECK (char_length(content) <= 4000),
  updated_by text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.supplier_passages (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  passage_id text NOT NULL CHECK (length(trim(passage_id)) > 0),
  supplier_id text NOT NULL,
  passage_kind text NOT NULL CHECK (passage_kind IN ('contract_terms', 'return_policy', 'supplier_catalog')),
  document_id text NOT NULL CHECK (length(trim(document_id)) > 0),
  document_title text NOT NULL,
  line_start integer NOT NULL CHECK (line_start > 0),
  line_end integer NOT NULL CHECK (line_end >= line_start),
  content text NOT NULL,
  embedding vector(1024),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, passage_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES public.suppliers (org_id, supplier_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS supplier_passages_org_document_idx
  ON public.supplier_passages (org_id, document_id);
CREATE INDEX IF NOT EXISTS supplier_passages_embedding_hnsw_idx
  ON public.supplier_passages USING hnsw (embedding vector_cosine_ops);

DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY['public.company_playbook', 'public.supplier_passages'];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s FOR ALL USING (org_id = NULLIF(current_setting(''app.tenant_id'', true), '''')) WITH CHECK (org_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      tbl
    );
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC, stockroom_connector', tbl);
    EXECUTE format('REVOKE TRUNCATE ON TABLE %s FROM PUBLIC, stockroom_connector', tbl);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON TABLE public.company_playbook TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.supplier_passages TO stockroom_connector;
