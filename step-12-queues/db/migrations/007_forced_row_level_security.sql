-- Enable and FORCE row-level security on every business table across all schemas.
-- Policies apply to ALL roles (including the table owner, because FORCE is set)
-- and fail closed when app.tenant_id is unset or empty.
DO $$
DECLARE
  tbl TEXT;
  business_tables TEXT[] := ARRAY[
    'public.customers',
    'public.categories',
    'public.products',
    'public.orders',
    'public.order_items',
    'staging.flat_sales',
    'normalization.sales_1nf',
    'normalization.orders_2nf',
    'normalization.products_2nf',
    'normalization.order_items_2nf'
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
    -- Close Lesson 19.10 TRUNCATE gap: RLS does not apply to TRUNCATE, so revoke from both roles.
    EXECUTE format('REVOKE TRUNCATE ON TABLE %s FROM PUBLIC, stockroom_connector, CURRENT_USER', tbl);
  END LOOP;
END $$;

-- Close Lesson 19.10 function/view/materialized-view gaps for the connector role.
REVOKE ALL ON ALL TABLES IN SCHEMA public, staging, normalization FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging, normalization FROM PUBLIC, stockroom_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public, staging, normalization REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, stockroom_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public, staging, normalization REVOKE ALL ON TABLES FROM PUBLIC, stockroom_connector;

-- Indexes to support tenant-scoped queries and keyset pagination on orders.
CREATE INDEX IF NOT EXISTS orders_org_ordered_at_order_id_idx
  ON public.orders (org_id, ordered_at DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS order_items_org_order_id_idx
  ON public.order_items (org_id, order_id);
