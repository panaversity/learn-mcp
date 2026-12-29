-- Least-privilege connector role for Hyperdrive. Created in SQL with NOBYPASSRLS
-- (roles made in the Neon console join neon_superuser and silently skip RLS).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS;
  ELSE
    ALTER ROLE stockroom_connector
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END $$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC, stockroom_connector;
GRANT USAGE ON SCHEMA public TO stockroom_connector;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.suppliers,
  public.locations,
  public.products,
  public.stock_levels,
  public.stock_movements,
  public.purchase_orders,
  public.purchase_order_lines,
  public.company_settings,
  public.audit_log
TO stockroom_connector;

REVOKE TRUNCATE ON TABLE
  public.suppliers,
  public.locations,
  public.products,
  public.stock_levels,
  public.stock_movements,
  public.purchase_orders,
  public.purchase_order_lines,
  public.company_settings,
  public.audit_log
FROM PUBLIC, stockroom_connector, CURRENT_USER;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.schema_migrations FROM PUBLIC, stockroom_connector;
  END IF;
END $$;
