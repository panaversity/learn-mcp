-- Step 07: multi-tenancy. Adds `tenants` routing + `company_settings` (per-company config), org_id in every key,
-- row-level security FORCED on both, connector read/write (no TRUNCATE; no schema change; NOBYPASSRLS).
-- Runs as OWNER. FORCE RLS means owner-side seeds must set_config('app.tenant_id', <org>, true). Applied to EVERY
-- tenant database (shared + each dedicated enterprise DB) -- see `npm run db:migrate:all`.

-- routing metadata. org_id PK; tier; which Hyperdrive binding. RLS forced.
CREATE TABLE IF NOT EXISTS tenants (
    org_id text NOT NULL PRIMARY KEY,
    tier   text NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared','enterprise')),
    database_binding_name text NOT NULL DEFAULT 'HYPERDRIVE',
    created_at timestamptz NOT NULL DEFAULT now()
);

-- per-company settings (official: currency, fiscal year start, sales threshold). org_id in key; RLS forced.
CREATE TABLE IF NOT EXISTS company_settings (
    org_id            text NOT NULL PRIMARY KEY,
    currency          text NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
    fiscal_year_start smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start BETWEEN 1 AND 12),
    sales_threshold   numeric(12,2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
    updated_at        timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON tenants, company_settings TO stockroom_connector;
REVOKE TRUNCATE ON tenants, company_settings FROM PUBLIC;
REVOKE TRUNCATE ON tenants, company_settings FROM stockroom_connector;
REVOKE TRUNCATE ON tenants, company_settings FROM CURRENT_USER;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.tenants','public.company_settings'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %s', replace(t,'.','_')||'_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON %s FOR ALL USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', replace(t,'.','_')||'_tenant_isolation', t);
  END LOOP;
END $$;
