# Cloud setup checklist

This repository can be prepared from GitHub, but cloud resources must be created in the owner's Cloudflare and Neon accounts. Do not commit secrets.

## 1. Cloudflare D1 and KV

From a terminal with Wrangler authenticated to the correct Cloudflare account:

```bash
npx wrangler login
npx wrangler d1 create stockroom-auth
npx wrangler kv namespace create SUPPLIER_CACHE
```

Copy the D1 database ID into `wrangler.jsonc` at `d1_databases[0].database_id`. Copy the KV namespace ID into `kv_namespaces[0].id`. Keep the binding names `AUTH_DB` and `SUPPLIER_CACHE`.

## 2. Generate and apply Better Auth schema

The schema-generation-only configuration is `src/auth.schema.ts`. It uses Node 22's built-in in-memory SQLite driver. Run the repository script to generate the migration at the expected path:

```bash
npm run auth:generate
```

Review `d1/migrations/0001_auth_schema.sql` and confirm the core, Organization, JWT and MCP OAuth tables are present. Only then apply it to the intended remote D1 environment, for example:

```bash
npx wrangler d1 migrations apply stockroom-auth --remote
```

Do not hand-write Better Auth's internal plugin tables from memory. Never apply staging migrations to production or vice versa.

## 3. Worker configuration and secrets

Set `BASE_URL` to the deployed Worker origin and `MCP_RESOURCE` to that same origin plus `/mcp`. These values must exactly match the public HTTPS URLs.

Set secrets through Wrangler (not GitHub files):

```bash
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put DATABASE_URL
npx wrangler secret put ONBOARDING_DATABASE_URL
```

Generate a strong random Better Auth secret locally. `DATABASE_URL` must use the dedicated Neon runtime role, not the migration owner.

## 4. Neon

Create the Neon database, apply SQL migrations `0001` through `0004` from `migrations/`, create the restricted runtime/onboarding roles, and configure `DATABASE_URL` plus `ONBOARDING_DATABASE_URL` as above. Keep `MIGRATION_DATABASE_URL` local to the migration operator; never add it as a Worker secret.

## 5. Remaining production gates

Before enabling customer data: complete and review Worker-safe CIMD, trusted organization onboarding and mapping, role checks, cross-tenant tests, and an end-to-end OAuth test in Claude and ChatGPT. Do not enable unauthenticated DCR to bypass the missing CIMD transport.
