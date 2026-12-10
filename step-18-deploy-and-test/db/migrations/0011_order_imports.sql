-- Idempotent, tenant-scoped progress for bulk order imports.
CREATE TABLE IF NOT EXISTS order_imports (
  org_id text NOT NULL, import_id text NOT NULL, user_id text NOT NULL, request_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','completed_with_failures','failed')),
  total_rows integer NOT NULL CHECK (total_rows >= 0), processed_rows integer NOT NULL DEFAULT 0 CHECK (processed_rows >= 0),
  failed_rows integer NOT NULL DEFAULT 0 CHECK (failed_rows >= 0), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id,import_id)
);
CREATE TABLE IF NOT EXISTS order_import_failures (
  org_id text NOT NULL, import_id text NOT NULL, row_number integer NOT NULL CHECK (row_number > 0),
  reason text NOT NULL CHECK (length(reason) <= 300), transient boolean NOT NULL DEFAULT false,
  PRIMARY KEY (org_id,import_id,row_number), FOREIGN KEY (org_id,import_id) REFERENCES order_imports(org_id,import_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS order_import_processed (
  org_id text NOT NULL, import_id text NOT NULL, row_number integer NOT NULL CHECK (row_number > 0),
  idempotency_key text NOT NULL, accounted boolean NOT NULL DEFAULT false,
  PRIMARY KEY (org_id,import_id,row_number), UNIQUE (org_id,idempotency_key),
  FOREIGN KEY (org_id,import_id) REFERENCES order_imports(org_id,import_id) ON DELETE CASCADE
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['order_imports','order_import_failures','order_import_processed'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL USING (org_id=current_setting(''app.tenant_id'',true)) WITH CHECK (org_id=current_setting(''app.tenant_id'',true))',t || '_tenant_isolation',t);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO stockroom_connector',t);
    EXECUTE format('REVOKE TRUNCATE ON %I FROM PUBLIC',t);
  END LOOP;
END $$;
