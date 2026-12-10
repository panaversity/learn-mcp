-- Step 15 (inherited Step-12 contract): bulk order import status.
-- The Step-12 contract (README) says an import is "recorded in an imports table in Neon" and `get_import_status`
-- reads "rows done, rows failed and why" from it. This step is self-contained, so the documented table lives here.
-- org_id in every key; RLS FORCED; connector read/write (no TRUNCATE; no schema change; NOBYPASSRLS).
-- Idempotency: `import_rows` PK (org_id, import_id, row_number) matches the deterministic order id used by
-- `PostgresOrderWriter`, so a retried queue message can never double-count or duplicate a row.
-- Applied to EVERY tenant database (shared + each dedicated enterprise DB) -- see `npm run db:migrate:all`.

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
    reason      text,                              -- bounded, non-sensitive status text; never row data
    transient   boolean NOT NULL DEFAULT false,    -- true => the batch may retry; false => permanent/dead-letter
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
