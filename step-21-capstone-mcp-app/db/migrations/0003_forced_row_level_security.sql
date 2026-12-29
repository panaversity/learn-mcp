-- Enable and FORCE row-level security on every business table. Policies apply
-- to ALL roles (including the owner, because FORCE is set) and fail closed
-- when app.tenant_id is unset or empty.
DO $$
DECLARE
  tbl TEXT;
  business_tables TEXT[] := ARRAY[
    'public.suppliers',
    'public.locations',
    'public.products',
    'public.stock_levels',
    'public.stock_movements',
    'public.purchase_orders',
    'public.purchase_order_lines',
    'public.company_settings',
    'public.audit_log'
  ];
BEGIN
  FOREACH tbl IN ARRAY business_tables LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s FOR ALL USING (org_id = NULLIF(current_setting(''app.tenant_id'', true), '''')) WITH CHECK (org_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      tbl
    );
    EXECUTE format('REVOKE TRUNCATE ON TABLE %s FROM PUBLIC, stockroom_connector, CURRENT_USER', tbl);
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, stockroom_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, stockroom_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, stockroom_connector;
