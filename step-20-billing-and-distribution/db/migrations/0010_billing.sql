-- Step 20: plans, Stripe sessions and Stripe events
--
-- Three tables, because billing has three questions:
--
--   public.org_plans                what plan is this company on, and which
--                                   Stripe customer/subscription is it?
--   public.stripe_checkout_sessions which company did this Checkout session
--                                   belong to? (the webhook's only way to find
--                                   the company; metadata is never trusted)
--   public.stripe_events            which Stripe events have we processed?
--                                   The primary key is the idempotency rule.
--
-- Row-level security is the same as every other business table: forced, with the
-- company coming from `app.tenant_id`, set per transaction from the verified
-- token. A company with no row is on Free, so no row has to be created to read a
-- plan.
--
-- One table needs a second road in: a Stripe webhook has no signed-in person, so
-- it resolves the company from `stripe_checkout_sessions` before any tenant is
-- known. Its policy therefore also accepts `app.billing_webhook = 'on'`, a flag
-- only the Worker's webhook code sets, and only for reading (`with check` stays
-- tenant-only, so the flag can never insert or change a row).
--
-- `last_event_at` is Stripe's `created` timestamp of the last applied event. The
-- webhook only applies an event at least as new, so a redelivery cannot undo a
-- newer plan and a late cancellation cannot downgrade a company that has already
-- paid again.

create table if not exists public.org_plans (
  org_id text primary key,
  plan text not null default 'free' check (plan in ('free', 'pro', 'team')),
  status text not null default 'active' check (status in ('active', 'past_due', 'cancelled')),
  stripe_customer_id text,
  stripe_subscription_id text,
  -- Stripe's `created` (unix seconds) of the newest event applied to this row.
  last_event_at bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The cancellation webhook arrives with a subscription id, not a session id.
create index if not exists org_plans_by_subscription
  on public.org_plans (stripe_subscription_id);

create table if not exists public.stripe_checkout_sessions (
  session_id text primary key,
  org_id text not null,
  plan text not null check (plan in ('pro', 'team')),
  -- The admin who started the checkout; recorded for the audit trail.
  created_by text not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table if not exists public.stripe_events (
  event_id text primary key,
  org_id text not null,
  type text not null,
  event_created bigint not null,
  applied boolean not null default false,
  received_at timestamptz not null default now()
);

alter table public.org_plans enable row level security;
alter table public.org_plans force row level security;
drop policy if exists tenant_isolation on public.org_plans;
create policy tenant_isolation on public.org_plans
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.stripe_events enable row level security;
alter table public.stripe_events force row level security;
drop policy if exists tenant_isolation on public.stripe_events;
create policy tenant_isolation on public.stripe_events
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.stripe_checkout_sessions enable row level security;
alter table public.stripe_checkout_sessions force row level security;
drop policy if exists tenant_isolation on public.stripe_checkout_sessions;
create policy tenant_isolation on public.stripe_checkout_sessions
  using (
    org_id = current_setting('app.tenant_id', true)
    or current_setting('app.billing_webhook', true) = 'on'
  )
  with check (org_id = current_setting('app.tenant_id', true));
