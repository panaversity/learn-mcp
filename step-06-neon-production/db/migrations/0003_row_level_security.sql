-- Step 06: row-level security, the demo sample schema, and the gaps RLS leaves
--
-- Three things happen here, in this order:
--
-- 1. The sample year is copied into a read-only `demo` schema. It sits outside
--    row-level security on purpose: it is the same for every company, contains
--    no real customer data, and is the source `seed_my_company_data` copies
--    from. Keeping it out of `public` means the business tables can be locked
--    down completely, with no "except org 'demo'" hole in any policy.
-- 2. Every business table gets row-level security, ENABLEd and FORCED, with a
--    policy that uses the company set for the current transaction. FORCE means
--    the table owner is filtered too, so no role skips the policy by accident.
-- 3. The gaps row-level security does not cover are closed: views read with the
--    caller's rights, and TRUNCATE (which RLS does not police) is taken away
--    from PUBLIC.
--
-- The company is set per transaction by the Worker:
--   select set_config('app.tenant_id', $1, true)
-- `true` makes the setting transaction-local, so a pooled connection never
-- carries one company's identity into the next company's request.
-- current_setting(..., true) returns NULL when nothing is set, so every
-- comparison is NULL, and a query with no company sees no rows: it fails closed.

-- --------------------------------------------------------
-- 1. The demo year, as a read-only sample
-- --------------------------------------------------------
create schema if not exists demo;

-- `create table ... as select` copies the data now, so later changes to the
-- business tables never change the sample. `if not exists` keeps this
-- idempotent: running the migration twice does not fail or duplicate rows.
create table if not exists demo.flat_sales as
  select * from staging.flat_sales where org_id = 'demo';
create table if not exists demo.categories as
  select * from public.categories where org_id = 'demo';
create table if not exists demo.products as
  select * from public.products where org_id = 'demo';
create table if not exists demo.customers as
  select * from public.customers where org_id = 'demo';
create table if not exists demo.orders as
  select * from public.orders where org_id = 'demo';
create table if not exists demo.order_items as
  select * from public.order_items where org_id = 'demo';

grant usage on schema demo to public;
grant select on all tables in schema demo to public;
-- No insert, update or delete: the sample is read-only for every role.

-- --------------------------------------------------------
-- 2. Row-level security on every business table
-- --------------------------------------------------------

-- staging.flat_sales: the raw spreadsheet is business data too.
alter table staging.flat_sales enable row level security;
alter table staging.flat_sales force row level security;
drop policy if exists tenant_isolation on staging.flat_sales;
create policy tenant_isolation on staging.flat_sales
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.customers enable row level security;
alter table public.customers force row level security;
drop policy if exists tenant_isolation on public.customers;
create policy tenant_isolation on public.customers
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.categories enable row level security;
alter table public.categories force row level security;
drop policy if exists tenant_isolation on public.categories;
create policy tenant_isolation on public.categories
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.products enable row level security;
alter table public.products force row level security;
drop policy if exists tenant_isolation on public.products;
create policy tenant_isolation on public.products
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.orders enable row level security;
alter table public.orders force row level security;
drop policy if exists tenant_isolation on public.orders;
create policy tenant_isolation on public.orders
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.order_items enable row level security;
alter table public.order_items force row level security;
drop policy if exists tenant_isolation on public.order_items;
create policy tenant_isolation on public.order_items
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- --------------------------------------------------------
-- 3. What row-level security does not cover
-- --------------------------------------------------------

-- A view runs with its owner's rights unless it is security_invoker, and an
-- owner's rights can reach rows the caller's policy would hide. Every view over
-- business tables is recreated so it reads with the caller's rights.
create or replace view public.vw_order_revenue with (security_invoker = true) as
select o.org_id,
       o.order_id,
       round(sum(i.quantity * i.unit_price), 2) as total_revenue
  from public.orders o
  join public.order_items i
    on i.org_id = o.org_id and i.order_id = o.order_id
 group by o.org_id, o.order_id;

create or replace view public.vw_monthly_revenue with (security_invoker = true) as
select o.org_id,
       to_char(o.order_date, 'YYYY-MM') as month,
       round(sum(i.quantity * i.unit_price), 2) as revenue
  from public.orders o
  join public.order_items i
    on i.org_id = o.org_id and i.order_id = o.order_id
 group by o.org_id, month;

-- TRUNCATE is not filtered by row-level security: it empties the whole table,
-- every company's rows, without reading any of them. So it must be a right the
-- server's role does not have at all.
revoke truncate on staging.flat_sales from public;
revoke truncate on public.customers, public.categories, public.products,
  public.orders, public.order_items from public;

-- The connector role is created in the Neon console, not here, because its
-- password must never appear in a committed file. It needs exactly:
--   select, insert, update, delete on the public business tables
--   select on every demo table and on schema_migrations
-- and nothing else: no CREATE, no ALTER, no TRUNCATE, no BYPASSRLS, and it is
-- not the table owner. The owner role runs migrations only.
