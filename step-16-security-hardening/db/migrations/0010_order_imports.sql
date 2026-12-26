-- Bulk order imports: one row per import the user started, read back by
-- get_import_status. Same tenant isolation as the other business tables:
-- forced RLS and one policy keyed on app.tenant_id.
CREATE TABLE public.imports (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  import_id text NOT NULL CHECK (length(trim(import_id)) > 0),
  user_id text NOT NULL CHECK (length(trim(user_id)) > 0),
  file_name text CHECK (file_name IS NULL OR char_length(file_name) <= 120),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'refused', 'failed')),
  total_rows integer NOT NULL CHECK (total_rows > 0),
  batches_queued integer NOT NULL CHECK (batches_queued >= 0),
  refused_reason text CHECK (refused_reason IS NULL OR char_length(refused_reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (org_id, import_id)
);

CREATE INDEX imports_org_user_created_idx
  ON public.imports (org_id, user_id, created_at DESC);

ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.imports;
CREATE POLICY tenant_isolation ON public.imports
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON TABLE public.imports FROM PUBLIC, stockroom_connector;
-- DELETE lets old imports be cleaned up; row-level security still scopes it.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.imports TO stockroom_connector;
REVOKE TRUNCATE ON TABLE public.imports FROM PUBLIC, stockroom_connector;
