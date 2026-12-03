-- The Stripe webhook (src/stripe.ts) arrives with a Stripe customer
-- id, not a company id, and - unlike a signed-in tool call - has no
-- verified tenant context to resolve a company from in the first
-- place. company_settings can't help here either: a dedicated-tier
-- company's own copy of that table lives in ITS OWN database, not the
-- shared one, so a lookup there would silently miss every dedicated
-- company. This column goes on the one table every company's control
-- plane row lives in regardless of tier (0005_tenants.sql), so the
-- webhook can resolve org_id -> tier -> the right binding, then do its
-- real write against company_settings on whichever database that is.
alter table tenants add column stripe_customer_id text;

create unique index tenants_stripe_customer_id_idx
  on tenants (stripe_customer_id)
  where stripe_customer_id is not null;
