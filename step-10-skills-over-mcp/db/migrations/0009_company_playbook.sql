-- Per-company sales playbook served through the company-playbook skill.
-- Same tenant isolation as company_settings: forced RLS and one policy.
CREATE TABLE public.company_playbook (
  org_id text PRIMARY KEY,
  sales_target numeric(14,2) NOT NULL CHECK (sales_target >= 0),
  product_terms text NOT NULL CHECK (char_length(product_terms) <= 1200),
  signoff_steps text NOT NULL CHECK (char_length(signoff_steps) <= 1200),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.company_playbook;
CREATE POLICY tenant_isolation ON public.company_playbook
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON TABLE public.company_playbook FROM PUBLIC, stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON TABLE public.company_playbook TO stockroom_connector;
REVOKE TRUNCATE ON TABLE public.company_playbook FROM PUBLIC, stockroom_connector;
