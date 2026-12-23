# Database setup and tenant safety

## Neon business database

Create a Neon PostgreSQL database. Keep its owner/migration connection string private. Apply all three migrations in order:

```bash
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0001_inventory_core.sql
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0002_auth_organization_mapping.sql
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0003_audit_events.sql
psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/0004_stock_movement_idempotency.sql
```

Do not put either database URL in Git, screenshots, or chat.

## Runtime database role

The Worker must use a dedicated runtime role that is not a superuser, table owner, or granted `BYPASSRLS`. Example role setup (run as the database owner; replace the password through a secure secret manager):

```sql
CREATE ROLE stockroom_runtime LOGIN PASSWORD 'REPLACE_OUTSIDE_GIT';
GRANT CONNECT ON DATABASE neondb TO stockroom_runtime;
GRANT USAGE ON SCHEMA public TO stockroom_runtime;
GRANT SELECT, INSERT ON products, suppliers, stock_movements, purchase_orders, purchase_order_items TO stockroom_runtime;
GRANT SELECT ON stock_balances, auth_company_map TO stockroom_runtime;
GRANT INSERT ON audit_events TO stockroom_runtime;
```

The runtime role must not receive INSERT, UPDATE, DELETE, or TRUNCATE on `auth_company_map`, and must not receive EXECUTE on the provisioning function. It may INSERT audit events but must not SELECT, UPDATE, DELETE or TRUNCATE them.

Create a separate login role for Better Auth's organization-created hook. It receives no direct table grants; it can execute only the narrow SECURITY DEFINER provisioning function:

```sql
CREATE ROLE stockroom_onboarding LOGIN PASSWORD 'REPLACE_OUTSIDE_GIT';
GRANT CONNECT ON DATABASE neondb TO stockroom_onboarding;
GRANT USAGE ON SCHEMA public TO stockroom_onboarding;
GRANT EXECUTE ON FUNCTION provision_stockroom_company(text, text) TO stockroom_onboarding;
```

Set `ONBOARDING_DATABASE_URL` to this restricted role's connection string. The function sets the new company UUID as transaction-local tenant context, inserts the company under the existing RLS policy, and creates the organization map. It is idempotent for an organization ID.

Set the Worker `DATABASE_URL` secret to the runtime role's connection string, not the migration owner's URL.

## Better Auth organization mapping

Better Auth's D1 `member` table is the source of truth for user membership and role. `src/membership.ts` verifies the OAuth subject against that table before it resolves the matching Neon company UUID through `auth_company_map`.

The organization ID is only a selection hint supplied by the caller; it does not grant access by itself. Better Auth D1 membership must exist for the verified user ID and selected organization ID. Roles map as follows:

- Better Auth `owner` or `admin` → Stockroom `manager`
- Better Auth `member` → Stockroom `staff`
- Unknown roles → denied

Better Auth's `afterCreateOrganization` hook calls `provision_stockroom_company` through the restricted onboarding role. Never let an ordinary MCP tool create or edit this mapping.

## Tenant transaction contract

Every business-data operation must execute through `withTenantDb`. The function sets `app.company_id` using transaction-local `set_config(..., true)`, so pooled connections do not retain a previous company's context.

Before calling it:
1. Verify the OAuth access token signature, issuer, expiry and exact audience.
2. Read the user ID only from the verified OAuth `sub` claim.
3. Check the requested organization membership in Better Auth's D1 `member` table.
4. Map the verified Better Auth role to `manager` or `staff`.
5. Resolve the organization's Neon company UUID from the read-only routing map.

Do not expose `company_id`, `user_id`, or `role` as authority-bearing MCP tool inputs.

## Onboarding

The Better Auth `afterCreateOrganization` hook calls the SECURITY DEFINER `provision_stockroom_company` function using `ONBOARDING_DATABASE_URL`. The function sets the new UUID as transaction-local tenant context so the forced company RLS policy remains active, then inserts the company and organization mapping. The onboarding login has no direct table privileges. The organization creator receives the Better Auth `owner` role, which maps to Stockroom `manager`. This flow is authored but still requires live Neon execution and integration testing.

## Verification status

The configured Neon branch was inspected directly. The expected business tables, `stock_balances` view, RLS policies (including FORCE RLS on tenant tables), `provision_stockroom_company` function, and `stock_movements.operation_id` column are present. Both restricted roles exist; `stockroom_onboarding` can execute the provisioning function and `stockroom_runtime` cannot. The runtime role's table grants were corrected and verified: SELECT/INSERT on products, suppliers, stock movements and purchase-order tables; SELECT on `stock_balances` and `auth_company_map`; INSERT only on `audit_events`; no direct access to `companies`. The database does not expose a migration ledger here, so the exact execution history of migration files 0001–0004 is not asserted. Run `tests/provisioning.sql` and `tests/tenant-rls.sql` in a disposable database before release. The D1 schema has not yet been applied remotely. Company provisioning, cross-tenant integration tests, and live deployment remain pending.
