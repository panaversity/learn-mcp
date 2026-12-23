-- 0007: the tenants catalog (TENANCY.md, book lesson 19.7).
--
-- One row per company that is NOT on the default shared tier, saying where its
-- data lives. The tenant router (src/db/router.ts) reads it once per request:
--   * no row, or tier 'shared' -> the shared database (env.HYPERDRIVE), with
--                                  row-level security, as in step 6;
--   * tier 'dedicated'         -> the company's own Neon database, through the
--                                  Hyperdrive binding named in database_binding
--                                  (for example HYPERDRIVE_ENTERPRISE).
-- Only the shared database's catalog is read. This migration also runs on
-- every dedicated database (all tenant databases share one schema), where the
-- table simply stays empty.
--
-- Tiers are set by an operator with `npm run tenant:set-tier` (owner role),
-- never by the Worker: stockroom_app may only read its own company's row, so
-- no tool, and no prompt injection, can move a company to another database.
create table tenants (
  org_id           text        primary key,
  tier             text        not null check (tier in ('shared', 'dedicated')),
  -- The name of a Hyperdrive binding in wrangler.jsonc, never a connection
  -- string: credentials stay in Hyperdrive, out of the database.
  database_binding text        check (database_binding ~ '^HYPERDRIVE_[A-Z0-9_]+$'),
  updated_at       timestamptz not null default now(),
  -- A dedicated company must name its database, and a shared one must not.
  constraint tenants_binding_matches_tier check ((tier = 'dedicated') = (database_binding is not null))
);

-- Row-level security, like the business tables: the Worker can only see the
-- catalog row of the company set for the current transaction.
alter table tenants enable row level security;
alter table tenants force  row level security;
create policy tenant_isolation on tenants for select to stockroom_app
  using (org_id = current_setting('app.tenant_id', true));

-- Read only for the Worker. Tier changes are an operator's job.
grant select on tenants to stockroom_app;

-- As in 0006: TRUNCATE ignores row-level security, so nobody gets it, not even
-- the owner running this migration (scripts use DELETE).
revoke truncate on tenants from current_user;
