-- The core Stockroom schema, normalized to 3NF: categories and
-- suppliers are their own tables (never a free-text column on
-- products) so a rename of either never requires touching every row
-- that references it, the same reasoning the sales server's own
-- schema (step 5) was built on.
create table categories (
  org_id text not null,
  category_id bigint generated always as identity,
  name text not null,
  primary key (org_id, category_id)
);

create table suppliers (
  org_id text not null,
  supplier_id bigint generated always as identity,
  name text not null,
  lead_time_days integer not null default 7,
  primary key (org_id, supplier_id)
);

-- description_embedding is nullable - a product only gets one once
-- db/embed.ts (or add_product, once it embeds on write) has run,
-- never a required column every insert must supply (bge-m3's
-- 1,024 dimensions, same model and size as the sales server's own
-- policy search, step 8).
create table products (
  org_id text not null,
  product_id bigint generated always as identity,
  sku text not null,
  name text not null,
  description text not null default '',
  description_embedding vector(1024),
  category_id bigint,
  supplier_id bigint,
  unit_cost numeric(12, 2) not null default 0,
  reorder_point integer not null default 0,
  reorder_quantity integer not null default 0,
  primary key (org_id, product_id),
  unique (org_id, sku),
  foreign key (org_id, category_id) references categories (org_id, category_id),
  foreign key (org_id, supplier_id) references suppliers (org_id, supplier_id)
);

-- Per-company settings: currency and fiscal year start. One row per
-- company, same row-level-security pattern as every other business
-- table (0003) - a company with no row yet reads back column
-- defaults, no provisioning step needed.
create table company_settings (
  org_id text primary key,
  currency text not null default 'USD',
  fiscal_year_start date not null default '2026-01-01',
  plan text not null default 'free',
  stripe_customer_id text,
  stripe_subscription_id text,
  updated_at timestamptz not null default now()
);

alter table company_settings
  add constraint company_settings_plan_check check (plan in ('free', 'pro', 'team'));

create unique index company_settings_stripe_customer_id_idx
  on company_settings (stripe_customer_id)
  where stripe_customer_id is not null;

-- The tenant registry: which tier each company is on, and - for a
-- dedicated-tier company - its own Stripe customer id for the webhook
-- to resolve back to a company (see step 20's own
-- 0014_tenant_stripe_customer.sql for why this can't live in
-- company_settings, which for a dedicated company lives in a
-- different database entirely). Deliberately NOT row-level-secured:
-- resolving a request's tenant context is what this table is for,
-- before app.tenant_id can even be set.
create table tenants (
  org_id text primary key,
  tier text not null default 'shared' check (tier in ('shared', 'dedicated')),
  stripe_customer_id text,
  created_at timestamptz not null default now()
);

create unique index tenants_stripe_customer_id_idx
  on tenants (stripe_customer_id)
  where stripe_customer_id is not null;
