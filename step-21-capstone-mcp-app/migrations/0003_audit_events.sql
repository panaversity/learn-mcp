-- Tenant-scoped append-only audit trail for business writes.
CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  actor_user_id text NOT NULL,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  entity_type text NOT NULL CHECK (length(entity_type) BETWEEN 1 AND 80),
  entity_id text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_events_company_created
  ON audit_events(company_id, created_at DESC);

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY audit_events_tenant_insert
  ON audit_events
  FOR INSERT
  WITH CHECK (company_id = nullif(current_setting('app.company_id', true), '')::uuid);

-- Runtime can append audit rows only; it cannot read, update or delete the audit trail.
REVOKE ALL ON audit_events FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_runtime') THEN
    GRANT INSERT ON audit_events TO stockroom_runtime;
    REVOKE SELECT, UPDATE, DELETE, TRUNCATE ON audit_events FROM stockroom_runtime;
  END IF;
END
$$;
