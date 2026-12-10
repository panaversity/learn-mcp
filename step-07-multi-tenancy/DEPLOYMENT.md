# Step 07 deployment configuration (executed 2026-12-07)

> **This deployment was executed on 2026-12-07.** The Worker `learn-mcp-step-07` is live at
> `https://learn-mcp-step-07.faqehanoor022.workers.dev/mcp`, with D1, Hyperdrive and the settings KV bound
> (see [`NOTES.md`](./NOTES.md)). The sections below are kept as the deployment checklist that was followed.


## 1. Bindings to create in the operator's Cloudflare account

| Binding | Kind | Required for | Notes |
| --- | --- | --- | --- |
| `AUTH_DB` | D1 database | all requests | Auth data only (`user`, `session`, `organization`, `member`, `invitation`, ...). Apply `migrations/`. |
| `HYPERDRIVE` | Hyperdrive config | shared-tier companies | Points at the shared Neon database as the **connector** role. **Query caching OFF.** |
| `HYPERDRIVE_ENT_<ORG>` | Hyperdrive config | each enterprise company | Points at that company's **own** Neon database as the connector role. **Query caching OFF.** One binding per enterprise company; the exact name comes from `tenants.database_binding_name` (default convention: `HYPERDRIVE_ENT_` + upper-cased org id with non-alphanumerics replaced by `_`). |
| `SETTINGS_KV` | KV namespace | company settings cache | Keys look like `org:<orgId>:settings`. No cross-company key is shared. |

The Worker holds **no PostgreSQL connection string**. Neon URLs live inside each Hyperdrive config; the owner
connection strings are only passed to the offline migration scripts through environment variables.

**Confirmed intended Neon (user/dashboard-confirmed; NOT independently Neon-API-verified):** use the **original**
project **`Step 07`** / `purple-scene-06698963`, production branch **`production`** / `br-cold-term-beng2fqg`, region
**AWS US East 2 (Ohio)**, default branch `production`. Do **not** create a new Neon project/branch for this; verify
live state separately before provisioning. The project `purple-night-69954879` / `br-little-union-bejualo6` was
**created by mistake**, is **not** intended for Step 07, and **must not be deleted**. **Production database name
remains UNKNOWN** (not documented; not `neondb` inference). `HYPERDRIVE` remains `REPLACE_WITH_YOUR_HYPERDRIVE_CONFIG_ID`
(placeholder; not configured). No secrets or connection strings here.

## 2. `wrangler.jsonc` shape after replacing placeholders

Replace the three `REPLACE_WITH_...` values and add one `hyperdrive` entry per enterprise company:

```jsonc
{
  "name": "learn-mcp-step-07",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-03",
  "d1_databases": [
    { "binding": "AUTH_DB", "database_name": "learn-mcp-step-07-auth",
      "database_id": "<D1_DATABASE_ID>", "migrations_dir": "migrations" }
  ],
  "hyperdrive": [
    { "binding": "HYPERDRIVE", "id": "<SHARED_HYPERDRIVE_CONFIG_ID>" },
    // one entry per enterprise company, e.g. org-enterprise:
    { "binding": "HYPERDRIVE_ENT_ORG_ENTERPRISE", "id": "<ENTERPRISE_HYPERDRIVE_CONFIG_ID>" }
  ],
  "kv_namespaces": [
    { "binding": "SETTINGS_KV", "id": "<KV_NAMESPACE_ID>" }
  ],
  "observability": { "enabled": true }
}
```

## 3. Secrets / vars (set with `wrangler secret put`, never committed)

| Name | Purpose |
| --- | --- |
| `BETTER_AUTH_SECRET` | Better Auth signing secret (at least 32 random characters). |
| `BETTER_AUTH_URL` | Public origin of the Worker, e.g. `https://learn-mcp-step-07.<subdomain>.workers.dev` (no trailing slash is required by the code). |
| `BETTER_AUTH_TRUSTED_ORIGINS` | Optional comma-separated extra origins. |

## 4. Offline migration inputs (never committed, never logged)

| Variable | Used by | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | `npm run db:migrate`, `npm run db:migrate:all` | Shared database **owner** connection. |
| `ENTERPRISE_DATABASE_URLS` | `npm run db:migrate:all` | Comma-separated **owner** connections for each enterprise database. |
| `TEST_ADMIN_DATABASE_URL` | `npm test` (test harness only) | Disposable local Postgres admin URL; the default targets Docker on `127.0.0.1:55432`. |

`tenants` is under forced row-level security, so the owner connection cannot enumerate all tenants. That is why
`db/migrate-all.mjs` takes enterprise owner URLs explicitly instead of reading connection strings (it never stores
connection strings in `tenants`; `database_binding_name` is only a Worker binding name).

## 5. Per-tenant routing row

After the enterprise database exists and its Hyperdrive binding is added, register the company's routing row in the
**shared** database. Because `tenants` has forced RLS, the owner must set the tenant for the same transaction:

```sql
BEGIN;
SELECT set_config('app.tenant_id', 'org-enterprise', true);
INSERT INTO tenants (org_id, tier, database_binding_name)
VALUES ('org-enterprise', 'enterprise', 'HYPERDRIVE_ENT_ORG_ENTERPRISE')
ON CONFLICT (org_id) DO UPDATE
SET tier = EXCLUDED.tier,
    database_binding_name = EXCLUDED.database_binding_name;
COMMIT;
```

Shared-tier companies need no row (the router defaults to `shared` / `HYPERDRIVE`).



## 6. Browser invitation acceptance route

No extra binding. The signed-in page is `GET /accept-invitation?id=<invitationId>` and accepts via `POST /accept-invitation`
(`{ invitationId }`, JSON or form) on the **`BETTER_AUTH_URL`** origin; session cookies are used. It reuses Better Auth
`POST /api/auth/organization/accept-invitation`. **No org/user id can be injected; no secret is rendered; no email is
sent.** `organization.requireEmailVerificationOnInvitation=true`, so the invitee must be **signed in with a matching,
verified email**. **Email verification is implemented** (`emailAndPassword.requireEmailVerification=true`; `POST /api/auth/send-verification-email`; `GET /api/auth/verify-email`; `emailVerification.expiresIn=3600`; **`/sign-in` page added**); in development/test, `src/auth/email.ts` `captureVerificationEmail` **captures** messages safely. **No production email provider is configured/claimed**; production MUST replace `captureVerificationEmail` with a real provider adapter + secrets
so invitees can become `emailVerified=true`, and provide a `/sign-in` page. The admin shares the invitation id/link
out of band. Invitee acceptance still requires membership re-check on the next MCP call; the connector must reconnect
to pick the newly joined company.

## 7. Deployment order (review only; do not run without approval)

1. Create the D1 auth database and apply `migrations/` with Wrangler.
2. Use the confirmed original Step 07 Neon project + `production` branch (see §1; `purple-scene-06698963` /
   `br-cold-term-beng2fqg`, user-confirmed, not API-verified; `purple-night-69954879` is mistaken, not intended, do
   not delete); create enterprise Neon database(s) only if needed. Run `npm run db:migrate:all` with the owner URLs
   (it applies the same numbered `db/migrations/*.sql` to every target).
3. Create the shared Hyperdrive config and each enterprise Hyperdrive config with **query caching off**, pointing at
   the **connector** role (never the owner, never a superuser/BYPASSRLS role).
4. Create the `SETTINGS_KV` namespace.
5. Put the secrets, replace the `wrangler.jsonc` placeholders, add enterprise bindings, and insert the `tenants` rows.
6. `npm run typecheck && npm test && npm run build`, then deploy only after approval.
7. Verify `/mcp` returns 401 without a token, then connect from Claude/ChatGPT as two companies and confirm a
   cross-company request is refused.

## 8. Known blocker

`wrangler deploy` for this step currently fails **before upload** with `ZodLazy is not a constructor` (`code 10021`)
in the shared Step-06/07 dependency set. It is not bypassed here; see `NOTES.md`. `wrangler deploy --dry-run` does not
reproduce it, so a successful dry run is not evidence that deployment works.

## 9. Not executed

No Cloudflare resource, Neon database, Hyperdrive config, KV namespace, secret, `tenants` row, migration, or deploy was
created or changed while preparing this file.


