CREATE TABLE public.company_settings (
  org_id text PRIMARY KEY,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start char(5) NOT NULL CHECK (fiscal_year_start ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'),
  sales_threshold numeric(14,2) NOT NULL CHECK (sales_threshold >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.company_settings;
CREATE POLICY tenant_isolation ON public.company_settings
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON TABLE public.company_settings FROM PUBLIC, stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON TABLE public.company_settings TO stockroom_connector;
REVOKE TRUNCATE ON TABLE public.company_settings FROM PUBLIC, stockroom_connector;
