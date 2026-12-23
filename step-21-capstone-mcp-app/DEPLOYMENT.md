# Deployment and release checklist

## Current configured environment

The checked-in `wrangler.jsonc` currently describes one staging Worker:
- Worker name: `stockroom-inventory`
- D1 database: `stockroom-auth-staging`
- D1 binding: `AUTH_DB`
- KV binding: `SUPPLIER_CACHE`

Do not treat this as production. A separate production Worker, D1 database, KV namespace, Neon database/branch and secrets have not yet been provisioned. The deploy workflow intentionally deploys only this staging configuration; it does not accept a production target until production resources and environment-specific Wrangler configuration exist.

## Staging prerequisites

Before deploying, configure the Cloudflare Worker with:
- `BETTER_AUTH_SECRET`: unique random value of at least 32 characters.
- `DATABASE_URL`: Neon runtime-role connection string, not the database owner.
- `ONBOARDING_DATABASE_URL`: restricted Neon onboarding-role connection string.
- `BASE_URL`: the exact public HTTPS Worker origin.
- `MCP_RESOURCE`: the exact public HTTPS Worker URL followed by `/mcp`.

Never commit these values or paste them into chat.

The D1 schema is stored in `d1/migrations/0001_auth_schema.sql`. Apply it to the configured staging database after reviewing the migration:

```bash
npx wrangler d1 migrations apply stockroom-auth-staging --remote
```

Apply Neon SQL migrations `migrations/0001_inventory_core.sql` through `migrations/0004_stock_movement_idempotency.sql` to the staging Neon database using a trusted migration connection. Then create the restricted runtime and onboarding roles as documented in `DATABASE.md`.

## GitHub Actions deployment

`.github/workflows/step-21-ci.yml` runs TypeScript checks and unit tests on pushes and pull requests.

`.github/workflows/step-21-deploy.yml` is a manual staging-only workflow. Add these GitHub repository secrets:
- `CLOUDFLARE_API_TOKEN` with the required Workers, D1 and KV permissions.
- `CLOUDFLARE_ACCOUNT_ID`.

The workflow runs the typecheck/build and unit tests before deploying the single configured staging Worker.

## Production gate

Production deployment is intentionally disabled until all of the following exist and have been verified:
- A separate production Worker and Wrangler environment configuration.
- Production D1 and KV resource IDs.
- A separate production Neon database/branch and restricted roles.
- Production-specific Better Auth, runtime database and onboarding secrets.
- Passing tenant-isolation integration tests and OAuth acceptance tests.

Do not point staging at production data.

## Rollback

Cloudflare Workers versions are immutable deployments. If a staging release fails:
1. Stop further deployments.
2. Use Cloudflare Workers Versions/Rollbacks to restore the last known-good version.
3. Keep database migrations backward-compatible; do not drop columns/tables in the same release that stops using them.
4. Re-run the smoke tests against the rolled-back Worker.

## Current status

The application code, generated Better Auth D1 schema, and staging Wrangler resource bindings are committed. Remote D1 migration application, Neon SQL migrations, runtime grants, Worker secrets, deployment, rollback rehearsal, OAuth testing and live endpoint verification remain pending. A successful Worker deployment alone does not prove OAuth readiness: the Worker-safe CIMD transport is a separate release gate documented in `CIMD_WORKER_DECISION.md`. Do not enable production client registration until its pinned-IP/TLS acceptance tests pass on the deployed Workers edge.
