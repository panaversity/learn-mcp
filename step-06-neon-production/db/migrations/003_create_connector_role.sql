-- Migration 003: Least-privilege connector role for the Worker.
--
-- The Worker connects as connector_step06. It can read and write the business
-- tables but cannot change the schema, and it has no BYPASSRLS (so it cannot
-- skip row-level security) and no TRUNCATE right (RLS does not apply to TRUNCATE).
-- This role is created in a SQL migration, never in the Neon console: a role made
-- in the console joins neon_superuser and gets BYPASSRLS, which skips every policy.

-- The owner role runs migrations (created by the migration tooling / Neon console
-- when the branch is provisioned). We only create the connector role here.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'connector_step06') THEN
    CREATE ROLE connector_step06 LOGIN NOBYPASSRLS;
  END IF;
END $$;

-- Grant only what the Worker needs: connect, schema usage, and table read/write.
GRANT CONNECT ON DATABASE neondb TO connector_step06;
GRANT USAGE ON SCHEMA public TO connector_step06;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items
  TO connector_step06;

-- The connector role must be able to log in (Hyperdrive connects as it)
-- but must not change the schema or bypass RLS.
-- Set its password separately via ALTER ROLE (never commit a password).
-- (No GRANT of CREATE, DROP, ALTER, or TRUNCATE; NOBYPASSRLS set above.)

-- Sequences used by BIGSERIAL primary keys.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO connector_step06;
