CREATE TABLE IF NOT EXISTS public.imports (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  import_id text NOT NULL CHECK (length(trim(import_id)) > 0),
  user_id text NOT NULL CHECK (length(trim(user_id)) > 0),
  request_id text NOT NULL DEFAULT 'import',
  kind text NOT NULL DEFAULT 'supplier_prices' CHECK (kind IN ('supplier_prices', 'stock_counts')),
  minimum_plan text NOT NULL DEFAULT 'free' CHECK (minimum_plan IN ('free', 'pro', 'team')),
  file_name text CHECK (file_name IS NULL OR char_length(file_name) <= 120),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'refused', 'failed')),
  total_rows integer NOT NULL CHECK (total_rows > 0),
  batches_queued integer NOT NULL DEFAULT 0 CHECK (batches_queued >= 0),
  refused_reason text CHECK (refused_reason IS NULL OR char_length(refused_reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (org_id, import_id)
);

CREATE INDEX IF NOT EXISTS imports_org_user_created_idx
  ON public.imports (org_id, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.import_rows (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  import_id text NOT NULL CHECK (length(trim(import_id)) > 0),
  row_number integer NOT NULL CHECK (row_number > 0),
  user_id text NOT NULL CHECK (length(trim(user_id)) > 0),
  status text NOT NULL CHECK (status IN ('done', 'failed')),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 300),
  record_id text,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, import_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS import_rows_org_import_status_idx
  ON public.import_rows (org_id, import_id, status);

DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY['public.imports', 'public.import_rows'];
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

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.imports TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.import_rows TO stockroom_connector;
