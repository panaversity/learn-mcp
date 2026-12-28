-- Manual integration test for PostgreSQL tenant isolation.
-- Prerequisites:
--   1. migrations/0001 through 0004 have been applied.
--   2. stockroom_runtime exists, is not owner/superuser/BYPASSRLS.
--   3. stockroom_runtime has the documented table privileges.
-- Run as the migration/owner role in a disposable test database.
-- This transaction rolls back all fixtures.

BEGIN;

SELECT set_config('app.company_id', '00000000-0000-0000-0000-00000000000a', true);
INSERT INTO companies (id, name)
VALUES ('00000000-0000-0000-0000-00000000000a', 'Tenant A Test');

INSERT INTO products (id, company_id, sku, name)
VALUES (
  '10000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0000-00000000000a',
  'A-PRIVATE',
  'Tenant A private product'
);

SELECT set_config('app.company_id', '00000000-0000-0000-0000-00000000000b', true);
INSERT INTO companies (id, name)
VALUES ('00000000-0000-0000-0000-00000000000b', 'Tenant B Test');

INSERT INTO products (id, company_id, sku, name)
VALUES (
  '10000000-0000-0000-0000-00000000000b',
  '00000000-0000-0000-0000-00000000000b',
  'B-PRIVATE',
  'Tenant B private product'
);

-- Switch to the actual restricted runtime role before asserting RLS behavior.
SET LOCAL ROLE stockroom_runtime;
SELECT set_config('app.company_id', '00000000-0000-0000-0000-00000000000a', true);

DO $rls_test$
DECLARE
  visible_b_products integer;
BEGIN
  SELECT count(*) INTO visible_b_products
  FROM products
  WHERE sku = 'B-PRIVATE';

  IF visible_b_products <> 0 THEN
    RAISE EXCEPTION 'RLS FAILURE: Tenant A can see Tenant B product';
  END IF;

  BEGIN
    INSERT INTO products (company_id, sku, name)
    VALUES (
      '00000000-0000-0000-0000-00000000000b',
      'A-CROSS-TENANT-ATTACK',
      'Should be rejected'
    );
    RAISE EXCEPTION 'RLS FAILURE: cross-tenant insert unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- Expected RLS rejection (SQLSTATE 42501).
  END;
  INSERT INTO stock_movements
    (company_id, product_id, movement_type, quantity_delta, created_by, operation_id)
  VALUES (
    '00000000-0000-0000-0000-00000000000a',
    '10000000-0000-0000-0000-00000000000a',
    'receipt',
    1,
    'test-user-a',
    '20000000-0000-0000-0000-00000000000a'
  )
  ON CONFLICT (company_id, operation_id) WHERE operation_id IS NOT NULL DO NOTHING;

  INSERT INTO stock_movements
    (company_id, product_id, movement_type, quantity_delta, created_by, operation_id)
  VALUES (
    '00000000-0000-0000-0000-00000000000a',
    '10000000-0000-0000-0000-00000000000a',
    'receipt',
    1,
    'test-user-a',
    '20000000-0000-0000-0000-00000000000a'
  )
  ON CONFLICT (company_id, operation_id) WHERE operation_id IS NOT NULL DO NOTHING;

  IF (SELECT count(*) FROM stock_movements WHERE operation_id = '20000000-0000-0000-0000-00000000000a') <> 1 THEN
    RAISE EXCEPTION 'IDEMPOTENCY FAILURE: repeated movement confirmation created duplicate rows';
  END IF;

  BEGIN
    INSERT INTO audit_events (company_id, actor_user_id, action, entity_type)
    VALUES (
      '00000000-0000-0000-0000-00000000000b',
      'test-user-a',
      'cross_tenant.test',
      'product'
    );
    RAISE EXCEPTION 'RLS FAILURE: cross-tenant audit insert unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- Expected RLS rejection (SQLSTATE 42501).
  END;
END $rls_test$;

ROLLBACK;
