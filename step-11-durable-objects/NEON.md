# Step 11 — Dedicated Neon (USER-CONFIRMED; NOT independently API-verified)

- Project name: step 11
- Project ID: calm-glade-28441733
- Production branch name: production
- Production branch ID: br-divine-shadow-behs75rg
- `production` is dedicated to Step 11 (USER-CONFIRMED; NOT independently API-verified)
- `production` is the user-confirmed intended target for BOTH Step 11 Neon PostgreSQL migrations (`db/migrations/0001–0009`) AND the production Worker Hyperdrive connection (USER-CONFIRMED; NOT independently API-verified; actual `DATABASE_URL` and Hyperdrive connection target NOT yet independently verified or configured here)
- Separate existing branch named `step-11`: USER-CONFIRMED exists; **NOT** the production target; **NOT** claimed identical to `production`; NOT independently API-verified; not deleted
- Region: AWS US East 2 (Ohio) (USER/DASHBOARD-CONFIRMED; NOT independently API-verified)
- Database name: neondb (USER/DASHBOARD-CONFIRMED; NOT independently API-verified)
- Owner (DB role): neondb_owner (USER/DASHBOARD-CONFIRMED; NOT independently API-verified; name only, no password/credential)
- Ownership: USER-CONFIRMED dedicated to Step 11; not reusing another Step's resources; NOT independently API-verified
- Verification status: USER-CONFIRMED — NOT independently API-verified via approved read-only Neon API; no SQL/connection; audit date 2026-12-06; no API verification date
- Connector/role (if any): name only, not documented here; no password
- Hyperdrive (if any): binding HYPERDRIVE; id recorded separately; query caching OFF; NO connection string here

## Branch reconciliation (USER-CONFIRMED; NOT API-verified)

- The repository (AGENTS.md / Step 11 README, "Copying a step") describes a **dedicated Step 11 branch `step-11`**, created from `step-10`, with its own migrations. A branch named **`step-11` also exists** (USER-CONFIRMED). 
- The user explicitly confirms a separate Neon **production** branch **`production`** (`br-divine-shadow-behs75rg`) **is dedicated to Step 11** and **is the intended target** for **BOTH** Step 11 Neon migrations (`db/migrations/0001–0009`) **AND** the production Worker **Hyperdrive** connection (USER-CONFIRMED). 
- **`step-11` and `production` are recorded separately; NOT claimed identical.** `step-11` is **not** the production target; **neither branch is deleted.** Repository naming intent (`step-11`) does not override the user-confirmed actual target (`production`).
- **NOT independently API-verified.** No Neon API/`neonctl`, no SQL, no connection. The actual `DATABASE_URL` (migration owner) and `HYPERDRIVE` connection target have **NOT yet been independently verified or configured** in this document/`wrangler.jsonc`; `wrangler.jsonc` `HYPERDRIVE.id` remains `REPLACE_WITH_YOUR_HYPERDRIVE_CONFIG_ID`. Resolve Hyperdrive provisioning separately before applying `db/migrations`. 
- **No resource created or reused from another Step.**

## Security

This document contains NO connection string, credential, password, token, `.dev.vars`, `.env`, `DATABASE_URL`, `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`, `stockroom_connector` password, or any secret. Nothing secret belongs in this document. No `wrangler secret`, no `.dev.vars`. Region and database name are UNKNOWN here, not guessed.

## Migration separation (do not mix; do not move or rename)

- **Cloudflare D1 (auth only, binding `AUTH_DB`, database `learn-mcp-step-11-auth`):** `migrations/0001_better_auth.sql`, `migrations/0002_rate_limit.sql` (`migrations_dir="migrations"`). Better Auth + `rateLimit`. Applied via Wrangler D1 migrations. **Separate from Neon.** **Not** `db/migrations`.
- **PostgreSQL / Neon (business data, binding `HYPERDRIVE` -> Neon):** `db/migrations/0001_staging_flat_sales.sql`, `0002_1nf_order_items.sql`, `0003_2nf_customers_products.sql`, `0004_3nf_orders_order_items.sql`, `0005_seed_demo.sql`, `0006_row_level_security.sql`, `0007_tenants_company_settings.sql`, `0008_pgvector.sql`, `0009_company_playbook.sql`. Numbered, in order; `schema_migrations`; `CREATE EXTENSION vector`; `org_id`; forced RLS `USING` + `WITH CHECK` `current_setting('app.tenant_id', true)`; `set_config('app.tenant_id', $1, true)`; `stockroom_connector` NOSUPERUSER NOBYPASSRLS; owner `DATABASE_URL` for migrations only (not in this document, not in the Worker); Hyperdrive query caching OFF. **Separate from D1.** **Not applied in this phase.**
- Never move or rename either migration directory; never apply D1 SQL to Neon or Neon SQL to D1.

## Wrangler (not changed here)

`HYPERDRIVE` binding `HYPERDRIVE`; `id` recorded separately (`REPLACE_WITH_YOUR_HYPERDRIVE_CONFIG_ID` placeholder in `wrangler.jsonc`, not set in this phase); **no Neon connection string in `wrangler.jsonc`.** No Hyperdrive created or configured here. No cloud resource created or modified.
