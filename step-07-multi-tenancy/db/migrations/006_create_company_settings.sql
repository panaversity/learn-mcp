-- Migration 006: Per-company settings (currency, fiscal year start, sales threshold).
-- Row-level security ensures each company only ever sees and edits its own row.
-- The Worker reads/writes this through the tenant router (RLS enforced).
CREATE TABLE IF NOT EXISTS company_settings (
  org_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'USD',
  fiscal_year_start TEXT NOT NULL DEFAULT '01-01',
  sales_threshold NUMERIC(12,2) NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id) REFERENCES organizations(org_id)
);

-- RLS: same policy as every business table.
ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_company_settings ON company_settings;

CREATE POLICY tenant_isolation_company_settings ON company_settings
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
