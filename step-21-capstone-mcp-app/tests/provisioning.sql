-- Test trusted Better Auth organization provisioning and idempotency.
-- Run as the migration/owner role in a disposable database after migrations 0001, 0002 and 0003.
-- All fixtures are rolled back.
BEGIN;

DO $$
DECLARE
  first_company_id uuid;
  second_company_id uuid;
  stored_name text;
BEGIN
  first_company_id := provision_stockroom_company('rls-provision-test-org', 'Provisioning Test Company');
  second_company_id := provision_stockroom_company('rls-provision-test-org', 'A Different Name Must Not Replace It');

  IF first_company_id <> second_company_id THEN
    RAISE EXCEPTION 'Provisioning is not idempotent for an organization ID';
  END IF;

  SELECT name INTO stored_name FROM companies WHERE id = first_company_id;
  IF stored_name <> 'Provisioning Test Company' THEN
    RAISE EXCEPTION 'Provisioning unexpectedly changed the existing company name';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth_company_map
    WHERE auth_organization_id = 'rls-provision-test-org'
      AND company_id = first_company_id
  ) THEN
    RAISE EXCEPTION 'Organization-to-company mapping was not created';
  END IF;
END
$$;

ROLLBACK;
