-- Year-end sales reports: one row per Workflow run, read back by
-- get_report_status. Same tenant isolation as the other business tables:
-- forced RLS and one policy keyed on app.tenant_id.
CREATE TABLE public.sales_reports (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  run_id text NOT NULL CHECK (length(trim(run_id)) > 0),
  user_id text NOT NULL CHECK (length(trim(user_id)) > 0),
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  status text NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired')),
  summary jsonb,
  refusal_reason text CHECK (refusal_reason IS NULL OR char_length(refusal_reason) <= 500),
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, run_id)
);

CREATE INDEX sales_reports_org_user_created_idx
  ON public.sales_reports (org_id, user_id, created_at DESC);

ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.sales_reports;
CREATE POLICY tenant_isolation ON public.sales_reports
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON TABLE public.sales_reports FROM PUBLIC, stockroom_connector;
-- DELETE lets old reports be cleaned up; row-level security still scopes it.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sales_reports TO stockroom_connector;
REVOKE TRUNCATE ON TABLE public.sales_reports FROM PUBLIC, stockroom_connector;
