-- Adds this step's billing fields to the existing company_settings
-- table rather than a new one - a company's plan is just another
-- per-company setting, same row-level-security policy (0006) already
-- covers it, and there's no second row to keep in sync.
alter table company_settings
  add column plan text not null default 'free',
  add column stripe_customer_id text,
  add column stripe_subscription_id text;

alter table company_settings
  add constraint company_settings_plan_check check (plan in ('free', 'pro', 'team'));

-- Looked up by the Stripe webhook (src/stripe.ts), which identifies
-- the company by Stripe's own customer id, not org_id - a unique
-- index makes that lookup exact and fast. Partial (where ... is not
-- null) because most rows have no Stripe customer yet (free plan,
-- never checked out).
create unique index company_settings_stripe_customer_id_idx
  on company_settings (stripe_customer_id)
  where stripe_customer_id is not null;
