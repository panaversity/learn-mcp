-- 0006: row-level security on every business table (book lessons 19.8 to 19.10).
--
-- Until now each query's `where org_id = $1` was the only thing keeping one
-- company's rows from another. One forgotten WHERE clause would leak. From
-- here the database itself filters every query the Worker runs, as a second
-- guard behind the tool code.
--
-- How a policy decides, for the connector role stockroom_app:
--   USING      which existing rows a query may see, update or delete;
--   WITH CHECK which rows an insert or update may write.
-- Both compare the row's org_id with the company set for the CURRENT
-- TRANSACTION by forTenant() (src/db/tenant.ts):
--   select set_config('app.tenant_id', $1, true)   -- true: this transaction only
-- current_setting('app.tenant_id', true) returns null when no company is set
-- (and '' if one was set and then cleared), and org_id = null is never true,
-- so a query with no company sees no rows and can write none: it fails closed.
--
-- ENABLE turns the policies on. FORCE applies them to the table's owner too.
-- (Neon's owner role still skips them: it has BYPASSRLS. That is why the
-- Worker never connects as the owner.)
--
-- One permissive policy per table, for stockroom_app only. Permissive policies
-- are OR-ed together, so a second, looser policy (say `using (true)` "for
-- reports") would quietly open every company's rows; the role check in
-- test/tenant-matrix.test.ts fails if any such policy appears.

alter table categories  enable row level security;
alter table categories  force  row level security;
create policy tenant_isolation on categories for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table products    enable row level security;
alter table products    force  row level security;
create policy tenant_isolation on products for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table customers   enable row level security;
alter table customers   force  row level security;
create policy tenant_isolation on customers for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table orders      enable row level security;
alter table orders      force  row level security;
create policy tenant_isolation on orders for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table order_items enable row level security;
alter table order_items force  row level security;
create policy tenant_isolation on order_items for all to stockroom_app
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The gaps row-level security doesn't cover (book lesson 19.10):

-- TRUNCATE ignores row-level security: it empties the whole table, every
-- company's rows. 0005 never granted it to stockroom_app; take it from the
-- owner role too (the one running this migration), on every table. Migrations
-- and scripts use DELETE.
revoke truncate on all tables in schema public, staging from current_user;
revoke truncate on all tables in schema public, staging from stockroom_app;

-- SECURITY DEFINER functions run with their owner's rights, which would skip
-- the policies. There are none in this database, and the connector may call no
-- function of ours: new functions are executable by everyone unless revoked.
revoke execute on all functions in schema public from public;
alter default privileges in schema public revoke execute on functions from public;

-- Views run with their OWNER's rights (and so skip row-level security) unless
-- created `with (security_invoker = true)`, and materialized views never apply
-- it. There are none, and the connector only has rights on the five tables
-- and staging.flat_sales (0005). The role check fails if that ever changes.
