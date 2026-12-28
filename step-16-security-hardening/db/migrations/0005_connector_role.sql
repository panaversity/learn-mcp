-- 0005: a least-privilege role for the Worker (book lessons 19.8 and 19.10).
--
-- Two roles from now on:
--   * neondb_owner (the owner role) owns the tables and runs these migrations.
--     Neon makes it a member of neon_superuser, which has BYPASSRLS, so it
--     would skip every row-level security policy. The Worker never uses it.
--   * stockroom_app (the connector role) is what the Worker connects as,
--     through Hyperdrive. It can read and write business rows, and nothing else:
--     no schema changes, no TRUNCATE, no BYPASSRLS, no other roles' rights.
--
-- It is created here with SQL, not in the Neon console: roles made in the
-- console join neon_superuser (and so get BYPASSRLS). Roles belong to a branch,
-- so this runs on each branch with the migrations. It starts as NOLOGIN: the
-- password is set per branch by `npm run db:app-role`, so it never lands in Git.
do $$
begin
  if not exists (select from pg_roles where rolname = 'stockroom_app') then
    create role stockroom_app nologin nocreatedb nocreaterole noinherit nobypassrls;
  end if;
  -- Neon's owner role isn't a full superuser, so it can't ALTER a role's
  -- superuser or BYPASSRLS flags. Check them instead, and stop the migration
  -- if a role with this name already exists with more rights than it should.
  if exists (
    select from pg_roles
    where rolname = 'stockroom_app'
      and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)
  ) then
    raise exception 'stockroom_app already exists with too many rights (superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION). Drop it and run this migration again.';
  end if;
  -- And it must not inherit another role's rights (neon_superuser would bring BYPASSRLS).
  if exists (
    select from pg_auth_members m join pg_roles r on r.oid = m.member
    where r.rolname = 'stockroom_app'
  ) then
    raise exception 'stockroom_app is a member of another role. Drop it and run this migration again.';
  end if;
end $$;

-- It may use the public schema's objects, but never create new ones there.
revoke create on schema public from public;
revoke create on schema public from stockroom_app;
grant usage on schema public to stockroom_app;

-- The five business tables: read and write rows. Deliberately no TRUNCATE
-- (row-level security doesn't apply to it), no REFERENCES and no TRIGGER.
grant select, insert, update, delete
  on categories, products, customers, orders, order_items
  to stockroom_app;

-- New rows get their ids from the tables' identity sequences.
grant usage on all sequences in schema public to stockroom_app;

-- compare_designs reads the original spreadsheet. It is the shared sample data
-- every company's demo copy came from, has no org_id and holds no company's
-- data, so read-only access to that one table is enough. The other staging
-- tables and schema_migrations stay out of reach.
grant usage on schema staging to stockroom_app;
grant select on staging.flat_sales to stockroom_app;
