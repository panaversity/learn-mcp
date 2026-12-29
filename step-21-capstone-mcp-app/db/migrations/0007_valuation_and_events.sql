CREATE TABLE IF NOT EXISTS public.valuation_reports (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  run_id text NOT NULL CHECK (length(trim(run_id)) > 0),
  user_id text NOT NULL CHECK (length(trim(user_id)) > 0),
  request_id text NOT NULL DEFAULT 'report',
  period_start text NOT NULL,
  period_end text NOT NULL CHECK (period_end >= period_start),
  report_uri text NOT NULL,
  status text NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'published', 'refused', 'expired', 'cancelled', 'failed')),
  summary jsonb,
  refusal_reason text CHECK (refusal_reason IS NULL OR char_length(refusal_reason) <= 500),
  products_read integer NOT NULL DEFAULT 0 CHECK (products_read >= 0),
  total_products integer NOT NULL DEFAULT 0 CHECK (total_products >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, run_id)
);

CREATE INDEX IF NOT EXISTS valuation_reports_org_user_created_idx
  ON public.valuation_reports (org_id, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.event_outbox (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  event_id text NOT NULL CHECK (length(trim(event_id)) > 0),
  name text NOT NULL CHECK (name IN ('stock.low', 'po.approved', 'delivery.received')),
  payload jsonb NOT NULL,
  user_id text NOT NULL CHECK (length(trim(user_id)) > 0),
  request_id text NOT NULL CHECK (length(trim(request_id)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  PRIMARY KEY (org_id, event_id)
);

CREATE INDEX IF NOT EXISTS event_outbox_org_created_idx
  ON public.event_outbox (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS event_outbox_unsent_idx
  ON public.event_outbox (org_id, created_at)
  WHERE sent_at IS NULL;

DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY['public.valuation_reports', 'public.event_outbox'];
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

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.valuation_reports TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON TABLE public.event_outbox TO stockroom_connector;
