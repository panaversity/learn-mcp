-- Create a least-privilege connector role for the Worker / Hyperdrive.
-- Must be created in SQL with NOBYPASSRLS (roles created in the Neon console or
-- API join neon_superuser, which grants BYPASSRLS and silently skips RLS).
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

-- Prevent schema changes by PUBLIC or the connector role.
REVOKE CREATE ON SCHEMA public, staging, normalization FROM PUBLIC, stockroom_connector;
GRANT USAGE ON SCHEMA public, staging, normalization TO stockroom_connector;

-- Business tables: read/write rows only, no DDL or TRUNCATE.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items
TO stockroom_connector;

-- Staging and normalization tables: read-only for compare_designs.
GRANT SELECT ON TABLE
  staging.flat_sales,
  normalization.sales_1nf,
  normalization.orders_2nf,
  normalization.products_2nf,
  normalization.order_items_2nf
TO stockroom_connector;

REVOKE TRUNCATE ON TABLE
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items,
  staging.flat_sales,
  normalization.sales_1nf,
  normalization.orders_2nf,
  normalization.products_2nf,
  normalization.order_items_2nf
FROM PUBLIC, stockroom_connector;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.schema_migrations FROM PUBLIC, stockroom_connector;
  END IF;
END $$;
