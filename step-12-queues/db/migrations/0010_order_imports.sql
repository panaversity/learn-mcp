-- Import status and per-row outcomes for the Step 12 queue consumer.
-- Tenant keys and forced RLS keep status and failure details inside the current company.
CREATE TABLE IF NOT EXISTS imports (
    org_id      text NOT NULL,
    import_id   text NOT NULL,
    user_id     text NOT NULL,
    request_id  text NOT NULL,
    total_rows  integer NOT NULL CHECK (total_rows >= 0),
    status      text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','processing','completed','completed_with_failures','failed')),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, import_id)
);

CREATE TABLE IF NOT EXISTS import_rows (
    org_id      text NOT NULL,
    import_id   text NOT NULL,
    row_number  integer NOT NULL CHECK (row_number >= 1),
    status      text NOT NULL CHECK (status IN ('succeeded','failed')),
    reason      text,
    transient   boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, import_id, row_number),
    FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id)
);
CREATE INDEX IF NOT EXISTS import_rows_failed ON import_rows (org_id, import_id, row_number) WHERE status = 'failed';

GRANT SELECT, INSERT, UPDATE, DELETE ON imports, import_rows TO stockroom_connector;
REVOKE TRUNCATE ON imports, import_rows FROM PUBLIC;
REVOKE TRUNCATE ON imports, import_rows FROM stockroom_connector;
REVOKE TRUNCATE ON imports, import_rows FROM CURRENT_USER;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.imports','public.import_rows'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %s', replace(t,'.','_')||'_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON %s FOR ALL USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', replace(t,'.','_')||'_tenant_isolation', t);
  END LOOP;
END $$;
