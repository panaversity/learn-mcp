-- 0006 (Step 06): production hardening.
--   * two least-privilege database roles: an OWNER role (runs migrations; owns schema+tables; NOBYPASSRLS; NOT
--     superuser; no TRUNCATE) and a CONNECTOR role (this Worker; read+write business rows ONLY; cannot change
--     schema; NOBYPASSRLS; no TRUNCATE; created here in SQL, NOT in the Neon console).
--   * row-level security FORCED on EVERY business table, policy FOR ALL roles, USING + WITH CHECK on
--     org_id = current_setting('app.tenant_id', true)  -> fails closed when no company is set; nothing outside
--     the current company is readable or writable. The app sets app.tenant_id per transaction via set_config($1).
--   * close lesson-19.10 gaps: org_id in every key/FK (step 5); identical "not found"; NO SECURITY DEFINER
--     functions created; NO views created (and no connector-readable non-security_invoker view); NO materialized
--     views; NO TRUNCATE right for either role; Hyperdrive query caching OFF (infra, see NOTES); no rows in logs.
--
-- Migrations run as the OWNER role (needs CREATEROLE to create stockroom_connector; on Neon this is the
-- non-superuser neondb_owner / stockroom_owner). Because FORCE RLS applies policies to the table owner too,
-- any owner-side seed/migration that touches business rows must ALSO set_config('app.tenant_id', <org>, true).

-- ---------------------------------------------------------------- connector role ----
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
        CREATE ROLE stockroom_connector
            LOGIN
            NOSUPERUSER
            NOBYPASSRLS          -- row-level security ALWAYS applies to this role (default; cannot be skipped)
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT;
        -- No password set here; the operator sets one separately (ALTER ROLE ... PASSWORD ...) / wrangler secret.
        -- NOBYPASSRLS is the default and a CREATEROLE (non-superuser) owner may not GRANT BYPASSRLS; we never do.
    END IF;
    -- A test asserts pg_roles.rolbypassrls = false for stockroom_connector; an existing role can't be re-hardened
    -- from a non-superuser migration, so it must have been created NOBYPASSRLS in the first place.
END
$$;

-- ------------------------------------------------------------------- grants ----
DO $$
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_connector', current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO stockroom_connector;
REVOKE CREATE ON SCHEMA public FROM stockroom_connector;          -- can't change schema
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

GRANT USAGE ON SCHEMA staging TO stockroom_connector;
REVOKE CREATE ON SCHEMA staging FROM stockroom_connector;

-- read + write business rows only (no DDL, no TRUNCATE, no ownership, no grant-option)
GRANT SELECT, INSERT, UPDATE, DELETE ON
    public.categories, public.products, public.customers, public.orders, public.order_items
TO stockroom_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_connector;         -- read-only staging for compare_designs

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector;
-- TRUNCATE is never granted by default and is explicitly revoked below.

-- no TRUNCATE for ANYONE on business tables (row-level security does not apply to TRUNCATE)
REVOKE TRUNCATE ON
    public.categories, public.products, public.customers, public.orders, public.order_items, staging.flat_sales
FROM PUBLIC;
REVOKE TRUNCATE ON
    public.categories, public.products, public.customers, public.orders, public.order_items, staging.flat_sales
FROM stockroom_connector;
REVOKE TRUNCATE ON
    public.categories, public.products, public.customers, public.orders, public.order_items, staging.flat_sales
FROM CURRENT_USER;
-- owner must not TRUNCATE either; revoke from the table-owning current_user AND from any stockroom_owner role if it exists.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_owner') THEN
        EXECUTE 'REVOKE TRUNCATE ON public.categories, public.products, public.customers, public.orders, public.order_items, staging.flat_sales FROM stockroom_owner';
    END IF;
END
$$;

-- connector must not touch migration bookkeeping
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'schema_migrations') THEN
        EXECUTE 'REVOKE ALL ON TABLE schema_migrations FROM stockroom_connector';
    END IF;
END
$$;

-- ------------------------------------------------------------------ RLS on every business table ----
DO $$
DECLARE
    t text;
    business_tables text[] := ARRAY[
        'public.categories',
        'public.products',
        'public.customers',
        'public.orders',
        'public.order_items',
        'staging.flat_sales'
    ];
BEGIN
    FOREACH t IN ARRAY business_tables LOOP
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
        -- one policy for ALL roles (not just connector), FOR ALL commands; same expression USING + WITH CHECK.
        EXECUTE format('DROP POLICY IF EXISTS %I ON %s', replace(t, '.', '_') || '_tenant_isolation', t);
        EXECUTE format(
            'CREATE POLICY %I ON %s FOR ALL '
            'USING (org_id = current_setting(''app.tenant_id'', true)) '
            'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
            replace(t, '.', '_') || '_tenant_isolation', t
        );
    END LOOP;
END
$$;
