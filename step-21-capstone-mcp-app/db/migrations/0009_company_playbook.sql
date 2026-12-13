-- Step 10: per-company playbook (plain data; NOT instructions). org_id PK; RLS forced; no TRUNCATE. Applied to every tenant DB.
CREATE TABLE IF NOT EXISTS company_playbook (
    org_id         text NOT NULL PRIMARY KEY,
    sales_targets  text NOT NULL DEFAULT '' CHECK (length(sales_targets) <= 2000),
    product_terms  text NOT NULL DEFAULT '' CHECK (length(product_terms) <= 4000),
    signoff_steps  text NOT NULL DEFAULT '' CHECK (length(signoff_steps) <= 2000),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON company_playbook TO stockroom_connector;
REVOKE TRUNCATE ON company_playbook FROM PUBLIC;
REVOKE TRUNCATE ON company_playbook FROM stockroom_connector;
REVOKE TRUNCATE ON company_playbook FROM CURRENT_USER;
ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_playbook_tenant_isolation ON company_playbook;
CREATE POLICY company_playbook_tenant_isolation ON company_playbook FOR ALL USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true));
