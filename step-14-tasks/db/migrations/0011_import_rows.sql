-- Per-row ledger for bulk imports. The primary key (org_id, import_id,
-- row_number) is the idempotency key: a message delivered twice can insert a
-- row's ledger entry only once, and the entry is written in the same
-- transaction as the order, so the two can never disagree.
CREATE TABLE public.import_rows (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  import_id text NOT NULL CHECK (length(trim(import_id)) > 0),
  row_number integer NOT NULL CHECK (row_number > 0),
  user_id text NOT NULL CHECK (length(trim(user_id)) > 0),
  status text NOT NULL CHECK (status IN ('done', 'failed')),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 300),
  order_id text,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, import_id)
);

CREATE INDEX import_rows_org_import_status_idx
  ON public.import_rows (org_id, import_id, status);

ALTER TABLE public.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_rows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.import_rows;
CREATE POLICY tenant_isolation ON public.import_rows
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON TABLE public.import_rows FROM PUBLIC, stockroom_connector;
-- DELETE lets old imports be cleaned up; row-level security still scopes it.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.import_rows TO stockroom_connector;
REVOKE TRUNCATE ON TABLE public.import_rows FROM PUBLIC, stockroom_connector;
