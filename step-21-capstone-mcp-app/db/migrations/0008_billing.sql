CREATE TABLE IF NOT EXISTS public.plans (
  plan_id text PRIMARY KEY,
  name text NOT NULL,
  monthly_units integer NOT NULL CHECK (monthly_units > 0),
  price_cents integer NOT NULL CHECK (price_cents >= 0)
);

INSERT INTO public.plans (plan_id, name, monthly_units, price_cents) VALUES
  ('free', 'Free', 100, 0),
  ('pro', 'Pro', 5000, 4900),
  ('team', 'Team', 20000, 14900)
ON CONFLICT (plan_id) DO UPDATE SET
  name = EXCLUDED.name,
  monthly_units = EXCLUDED.monthly_units,
  price_cents = EXCLUDED.price_cents;

CREATE TABLE IF NOT EXISTS public.company_plans (
  org_id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES public.plans(plan_id),
  stripe_customer_id text UNIQUE,
  stripe_subscription_id text UNIQUE,
  last_stripe_event_at bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.stripe_checkout_sessions (
  session_id text PRIMARY KEY,
  org_id text NOT NULL,
  plan_id text NOT NULL REFERENCES public.plans(plan_id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.stripe_events (
  event_id text PRIMARY KEY,
  event_created bigint NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY['public.company_plans', 'public.stripe_checkout_sessions'];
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

REVOKE ALL ON TABLE public.plans, public.stripe_events FROM PUBLIC, stockroom_connector;
REVOKE TRUNCATE ON TABLE public.plans, public.stripe_events FROM PUBLIC, stockroom_connector;

CREATE OR REPLACE FUNCTION public.billing_company_for_checkout_session(p_session_id text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM public.stripe_checkout_sessions WHERE session_id = p_session_id
$$;

CREATE OR REPLACE FUNCTION public.billing_company_for_subscription(p_subscription_id text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM public.company_plans WHERE stripe_subscription_id = p_subscription_id
$$;

REVOKE ALL ON FUNCTION public.billing_company_for_checkout_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.billing_company_for_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.billing_company_for_checkout_session(text) TO stockroom_connector;
GRANT EXECUTE ON FUNCTION public.billing_company_for_subscription(text) TO stockroom_connector;

GRANT SELECT ON TABLE public.plans TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON TABLE public.company_plans TO stockroom_connector;
GRANT SELECT, INSERT ON TABLE public.stripe_checkout_sessions TO stockroom_connector;
GRANT SELECT, INSERT ON TABLE public.stripe_events TO stockroom_connector;
