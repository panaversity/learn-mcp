-- Step 20 (Billing & Distribution): plans + per-company billing + Stripe checkout session registry +
-- Stripe event idempotency. Honest boundaries:
--   * `plans` is GLOBAL reference data (not a tenant table): three plans, per-plan MONTHLY LIMIT (usage units
--     per company per UTC calendar month; NULL = unlimited). NOT row-level-security forced; every connector
--     may read it; only owners run migrations to change it. stripe_price_id is NOT a secret (Stripe price ids
--     are public in checkout); the Stripe SECRET key + webhook secret are Wrangler secrets, never in SQL.
--   * `company_billing`, `stripe_checkout_sessions` are per-tenant business tables: org_id PK/FK, RLS FORCED,
--     policy on org_id = current_setting('app.tenant_id', true), connector NOBYPASSRLS, no TRUNCATE.
--   * `stripe_events` is operational idempotency bookkeeping keyed by Stripe's globally-unique event id;
--     it holds no tenant business data (org_id recorded only AFTER signature verification + narrow lookup).
--     Connector may SELECT + INSERT only; no UPDATE/DELETE (process-each-event-once cannot be rewritten).
--     NOT row-level-security forced because a duplicate check must happen BEFORE a tenant is known;
--     org resolution itself uses `stripe_checkout_org`, a NARROW SECURITY DEFINER lookup returning ONLY org_id.
-- Runs as OWNER. Applied to EVERY tenant database (see db/migrate-all.mjs).

-- ---------------------------------------------------------------- plans (global reference) ----
CREATE TABLE IF NOT EXISTS plans (
    plan                 text NOT NULL PRIMARY KEY CHECK (plan IN ('free','pro','team')),
    name                 text NOT NULL,
    monthly_limit        integer CHECK (monthly_limit IS NULL OR monthly_limit >= 0),   -- NULL = unlimited
    price_monthly_cents  integer NOT NULL DEFAULT 0 CHECK (price_monthly_cents >= 0),
    stripe_price_id      text,                                                        -- Stripe test-mode price id; not a secret
    created_at           timestamptz NOT NULL DEFAULT now()
);

-- Three plans; per-plan monthly limits. (Prices are illustrative; operator sets real Stripe prices in Stripe +
-- mirrors the ids here. Free has no Stripe price.) Never silently overwrite an operator's configured price id.
INSERT INTO plans (plan, name, monthly_limit, price_monthly_cents, stripe_price_id) VALUES
    ('free', 'Free', 100, 0, NULL),
    ('pro',  'Pro',  10000, 2000, NULL),
    ('team', 'Team', 100000, 9900, NULL)
ON CONFLICT (plan) DO NOTHING;

-- ---------------------------------------------------------------- company billing (per tenant) ----
CREATE TABLE IF NOT EXISTS company_billing (
    org_id                    text NOT NULL PRIMARY KEY,
    plan                      text NOT NULL DEFAULT 'free' REFERENCES plans(plan),
    billing_status            text NOT NULL DEFAULT 'active' CHECK (billing_status IN ('active','past_due','canceled')),
    stripe_customer_id        text,
    stripe_subscription_id    text,
    stripe_checkout_session_id text,                       -- last checkout session recorded against THIS company
    last_stripe_event_created bigint NOT NULL DEFAULT 0,   -- unix seconds of last APPLIED Stripe event; out-of-order guard
    last_stripe_event_id      text,
    plan_changed_at           timestamptz NOT NULL DEFAULT now(),
    created_at                timestamptz NOT NULL DEFAULT now(),
    updated_at                timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Stripe checkout session registry ----
-- ONE row per server-created Checkout session. org_id + plan come from OUR server, never from event metadata.
CREATE TABLE IF NOT EXISTS stripe_checkout_sessions (
    session_id          text NOT NULL PRIMARY KEY,          -- Stripe checkout session id (cs_...)
    org_id              text NOT NULL,                      -- company recorded server-side; THE source of truth
    plan                text NOT NULL,                      -- plan the user is buying; read back on the webhook
    status              text NOT NULL DEFAULT 'created' CHECK (status IN ('created','completed','expired','canceled')),
    stripe_customer_id  text,
    created_by          text NOT NULL,                      -- user id of owner/admin who started checkout (not trusted from event)
    created_at          timestamptz NOT NULL DEFAULT now(),
    completed_at        timestamptz
);
CREATE INDEX IF NOT EXISTS stripe_checkout_sessions_org ON stripe_checkout_sessions (org_id);

-- ---------------------------------------------------------------- Stripe event idempotency ----
CREATE TABLE IF NOT EXISTS stripe_events (
    event_id     text NOT NULL PRIMARY KEY,                 -- process each Stripe event once
    org_id       text,                                      -- resolved org (recorded after verification); informational
    event_type   text NOT NULL,
    created      bigint NOT NULL DEFAULT 0,                 -- Stripe event.created (unix seconds)
    processed_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- grants ----
GRANT SELECT ON plans TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON company_billing, stripe_checkout_sessions TO stockroom_connector;
GRANT SELECT, INSERT ON stripe_events TO stockroom_connector;            -- no UPDATE/DELETE: events are write-once
REVOKE TRUNCATE ON plans, company_billing, stripe_checkout_sessions, stripe_events FROM PUBLIC;
REVOKE TRUNCATE ON plans, company_billing, stripe_checkout_sessions, stripe_events FROM stockroom_connector;
REVOKE TRUNCATE ON plans, company_billing, stripe_checkout_sessions, stripe_events FROM CURRENT_USER;
REVOKE UPDATE, DELETE ON stripe_events FROM stockroom_connector;

-- ---------------------------------------------------------------- RLS on per-tenant tables ----
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.company_billing','public.stripe_checkout_sessions'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %s', replace(t,'.','_')||'_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON %s FOR ALL USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      replace(t,'.','_')||'_tenant_isolation', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- narrow lookup (SECURITY DEFINER) ----
-- The Stripe webhook has NO signed-in user and NO app.tenant_id; forced RLS would hide the session row.
-- This NARROW function returns ONLY the company id for one session id (no other columns, no tenant data,
-- no search over rows). Callers then `SELECT set_config('app.tenant_id', org, true)` (forTenant) BEFORE any
-- plan change. org NEVER comes from event metadata / client_reference_id / client-supplied fields.
-- (The scaffold's step-6 migration created no SECURITY DEFINER functions; this step's webhook requirement
-- needs exactly one narrow, auditable lookup, granted only to the connector role.)
CREATE OR REPLACE FUNCTION stripe_checkout_org(p_session_id text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT org_id FROM stripe_checkout_sessions WHERE session_id = p_session_id LIMIT 1 $$;

CREATE OR REPLACE FUNCTION stripe_subscription_org(p_subscription_id text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT org_id FROM company_billing WHERE stripe_subscription_id = p_subscription_id LIMIT 1 $$;

REVOKE ALL ON FUNCTION stripe_checkout_org(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION stripe_subscription_org(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stripe_checkout_org(text) TO stockroom_connector;
GRANT EXECUTE ON FUNCTION stripe_subscription_org(text) TO stockroom_connector;
