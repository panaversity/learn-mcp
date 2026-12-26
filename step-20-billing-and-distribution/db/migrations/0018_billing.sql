-- Billing: plans, each company's plan, the Checkout sessions we created, and
-- the Stripe events we have processed.
--
-- The server checks the plan on every tool call; payment itself happens on
-- Stripe's pages, never in the chat. Stripe tells us about a payment with a
-- webhook, which arrives with no signed-in user.

CREATE TABLE public.plans (
  plan_id text PRIMARY KEY,
  name text NOT NULL,
  monthly_units integer NOT NULL CHECK (monthly_units > 0),
  price_cents integer NOT NULL CHECK (price_cents >= 0)
);

INSERT INTO public.plans (plan_id, name, monthly_units, price_cents) VALUES
  ('free', 'Free', 50, 0),
  ('pro', 'Pro', 2500, 2900),
  ('team', 'Team', 12000, 9900)
ON CONFLICT (plan_id) DO NOTHING;

-- One row per company. The plan lives here, not in a screen or a skill.
CREATE TABLE public.company_plans (
  org_id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES public.plans(plan_id),
  stripe_customer_id text UNIQUE,
  stripe_subscription_id text UNIQUE,
  -- Stripe's timestamp of the last applied change; an older event is ignored.
  last_stripe_event_at bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A Checkout session is recorded against its company when the server creates
-- it, so the webhook can find the company from the session ID alone - never
-- from metadata or from anything the client sent.
CREATE TABLE public.stripe_checkout_sessions (
  session_id text PRIMARY KEY,
  org_id text NOT NULL,
  plan_id text NOT NULL REFERENCES public.plans(plan_id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Every Stripe event is recorded once, in the tenant database that owns it.
-- It holds no tenant data (event IDs only), so it has no tenant policy.
CREATE TABLE public.stripe_events (
  event_id text PRIMARY KEY,
  event_created bigint NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.company_plans;
CREATE POLICY tenant_isolation ON public.company_plans
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE public.stripe_checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_checkout_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.stripe_checkout_sessions;
CREATE POLICY tenant_isolation ON public.stripe_checkout_sessions
  FOR ALL
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

-- The webhook has no signed-in user, so forced RLS hides these rows even from
-- the connector. These two narrow lookups are the only way in: each returns
-- only a company ID for one Stripe ID, never any other column. They run as
-- their owner (the migration role, which has BYPASSRLS). Keep them this narrow.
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

-- The plan catalog is read-only to the server; it holds no tenant data.
GRANT SELECT ON TABLE public.plans TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON TABLE public.company_plans TO stockroom_connector;
GRANT SELECT, INSERT ON TABLE public.stripe_checkout_sessions TO stockroom_connector;
GRANT SELECT, INSERT ON TABLE public.stripe_events TO stockroom_connector;

REVOKE TRUNCATE ON TABLE
  public.plans,
  public.company_plans,
  public.stripe_checkout_sessions,
  public.stripe_events
FROM PUBLIC, stockroom_connector;
