# Secrets & per-environment configuration (Step 19)

**Nothing secret is committed.** `wrangler.jsonc` contains only non-secret placeholders (`REPLACE_WITH_YOUR_*`).
`.dev.vars.example` contains placeholders; real local values go in `.dev.vars` (git-ignored). `.github/workflows/ci.yml`
references secret NAMES only.

## Per-environment secrets (Cloudflare)

Set per env (NOT in `wrangler.jsonc`, NOT in CI YAML). Run once per env; values never printed.

```sh
wrangler secret put BETTER_AUTH_SECRET   # dev (no flag), staging, production
wrangler secret put BETTER_AUTH_SECRET --env staging
wrangler secret put BETTER_AUTH_SECRET --env production
# repeat for every secret below; staging and production values MUST differ
```

| Secret | Required | Notes |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | yes | Long random per env (`openssl rand -base64 32`). Different per env. |
| `BETTER_AUTH_URL` | yes | Origin, no trailing slash. Currently set as non-secret `vars` placeholder per env; may instead be a secret. Must match the env's host (production = custom domain). |
| `BETTER_AUTH_TRUSTED_ORIGINS` | optional | Comma-separated extra trusted origins. |
| Neon password / connection string | yes (runtime) | NOT in `wrangler.jsonc`. The per-env Hyperdrive config in Cloudflare holds the Neon connection string (including password); Hyperdrive query caching OFF. Own Neon project/branch per env (dev `dev`, staging `staging`, production `main`). |
| `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` | local dev only | `.dev.vars` / env for `wrangler dev`; MUST include the Neon password. Never committed. |
| `DATABASE_URL` / migration connection string | migrations only | Owner role for Neon migrations; git-ignored file or CI secret (`STAGING_DATABASE_URL` / `PRODUCTION_DATABASE_URL`). Not read by the Worker at runtime. Never committed. |
| Cloudflare Workers AI | binding `AI` | No secret; platform binding. |

## Non-secret per-env IDs (placeholders; not secrets, but not invented)

`database_id` (D1), Hyperdrive `id`, KV namespace `id`, Workflow name, Queue names, DO namespace, custom-domain
pattern. Fill after `wrangler d1 create`, `wrangler hyperdrive create`, `wrangler kv namespace create`, queue/workflow
setup. `NEON_BRANCH` `vars` label per env. No tenant data shared between environments.

## CI secrets (GitHub; names only; never committed)

| Secret | Used by | Notes |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | staging + production jobs | Cloudflare API token, scoped to Workers/D1/KV/Queues/Workflows/Hyperdrive + routes on this account. |
| `CLOUDFLARE_ACCOUNT_ID` | staging + production jobs | Not secret in itself; still kept out of committed files. |
| `ANTHROPIC_API_KEY` | `eval-staging` job | Anthropic key for the step-17 automated eval against staging. **CI secret.** |
| `MCP_ACCESS_TOKEN` | `eval-staging` job | Better Auth OAuth bearer for a staging test user to read `tools/list`. **CI secret.** |
| `STAGING_MCP_URL` | `eval-staging` job | `https://<staging-host>/mcp`. May be a repo/environment **var**, not a secret. |
| `STAGING_DATABASE_URL` | `deploy-staging` job | Neon staging owner connection string for migrations. **CI secret.** |
| `PRODUCTION_DATABASE_URL` | `deploy-production` job | Neon production owner connection string for migrations. **CI secret.** |

Runtime secrets for staging/production workers are set on Cloudflare per env (above); CI passes only the deploy token.

## GitHub environment protection

- Environment `staging`: restrict to `main`; secrets above scoped to it.
- Environment `production`: **required reviewers (manual approval)**; restrict to protected `main`; secrets scoped to it;
  separate values from staging. Production job `needs` the `eval-staging` gate.
- Protect `main`; no committing secrets; secret scanning on.

## Never

Commit real secrets, print secrets in logs, share secrets between environments, copy production tenant data into
staging/dev, or put a Neon password in `wrangler.jsonc`.
