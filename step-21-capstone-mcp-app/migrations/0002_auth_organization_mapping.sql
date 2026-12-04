-- Link Better Auth organizations to the Neon company UUID used by RLS.
-- This table contains only tenant routing metadata, not business records.
CREATE TABLE IF NOT EXISTS auth_company_map (
  auth_organization_id text PRIMARY KEY,
  company_id uuid NOT NULL UNIQUE REFERENCES companies(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_company_map_company
  ON auth_company_map(company_id);

REVOKE ALL ON auth_company_map FROM PUBLIC;

-- Runtime may read the routing map after verifying membership in Better Auth/D1.
-- It must never be allowed to create or modify organization mappings.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_runtime') THEN
    GRANT SELECT ON auth_company_map TO stockroom_runtime;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON auth_company_map FROM stockroom_runtime;
  END IF;
END
$$;

-- Trusted onboarding function. It inserts the company under the same RLS policy
-- used by normal tenant queries, then creates the organization routing row.
CREATE OR REPLACE FUNCTION provision_stockroom_company(
  p_auth_organization_id text,
  p_company_name text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  existing_company_id uuid;
  new_company_id uuid := gen_random_uuid();
BEGIN
  IF p_auth_organization_id IS NULL OR length(trim(p_auth_organization_id)) = 0 THEN
    RAISE EXCEPTION 'organization id is required';
  END IF;
  IF p_company_name IS NULL OR length(trim(p_company_name)) NOT BETWEEN 2 AND 160 THEN
    RAISE EXCEPTION 'company name must be between 2 and 160 characters';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_auth_organization_id), 0);

  SELECT company_id INTO existing_company_id
  FROM auth_company_map
  WHERE auth_organization_id = p_auth_organization_id;

  IF existing_company_id IS NOT NULL THEN
    RETURN existing_company_id;
  END IF;

  PERFORM set_config('app.company_id', new_company_id::text, true);
  INSERT INTO companies (id, name)
  VALUES (new_company_id, trim(p_company_name));

  INSERT INTO auth_company_map (auth_organization_id, company_id)
  VALUES (p_auth_organization_id, new_company_id);

  RETURN new_company_id;
END;
$$;

REVOKE ALL ON FUNCTION provision_stockroom_company(text, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_onboarding') THEN
    GRANT EXECUTE ON FUNCTION provision_stockroom_company(text, text) TO stockroom_onboarding;
  END IF;
END
$$;
