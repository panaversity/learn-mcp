# Release Checklist (Step 18)

Per-release checklist. **Nothing here is pre-filled with results; tick boxes only after actually doing them.** Dev,
staging and production were deployed by hand on 2026-12-10 (see `NOTES.md`); no CI results are claimed.

## 0. Preconditions

- [ ] Working tree clean; CI green on `main` (tests + architecture check + typecheck) — see `.github/workflows/ci.yml`.
- [ ] All placeholders filled (D1 ids, Hyperdrive ids + per-env Neon, KV ids, custom domain, `BETTER_AUTH_URL`, per-env secrets; see `SECRETS.md`). No secrets committed.
- [ ] No tenant data shared between environments (see "Environment separation" below).

## 1. Versioning

- [ ] Bump version (semver: `MAJOR.MINOR.PATCH`) in `package.json`.
- [ ] Keep `SERVER_INFO.version` in `src/index.ts` in sync with `package.json` version.
- [ ] Decide bump: PATCH (fixes), MINOR (backward-compatible features), MAJOR (breaking tool/schema/auth changes).
- [ ] Tag release `vX.Y.Z` on `main` AFTER production deploy succeeds. (Tagging not done here.)

## 2. Changelog

- [ ] Add `CHANGELOG.md` entry for `X.Y.Z`: date, Added/Changed/Fixed/Security/Deprecated/Removed; call out tool additions/renames, schema changes, widget changes, migrations, secret/env changes.
- [ ] Link notable PRs. Note any DB migration applied and its rollback.

## 3. Database migrations (per env; own data)

- [ ] D1 auth migrations applied to the target env D1 (`wrangler d1 migrations apply ... --env <env> --remote`).
- [ ] Neon migrations applied to the target env branch only (`npm run db:migrate`, owner role; RLS untouched).
- [ ] Confirm migrations are expand/contract + backward-compatible for gradual rollout; have a rollback plan; take a snapshot/backup before production migrations.
- [ ] No migration copies tenant data across environments.

## 4. Tenant isolation BEFORE production (mandatory gate)

- [ ] **Cross-tenant suite against STAGING before prod.** Run the Step-07 cross-tenant suite (`test/tenancy/tenancy.node.test.ts`)
      against the **staging** environment (two companies; acts as A, tries to reach B every way; EVERY attempt fails),
      using staging-only `TEST_CONNECTOR_URL` / `TEST_OWNER_URL` / `TEST_BYPASS_URL` (or staging Neon + staging seeds).
      Command shape: `npx vitest run --config vitest.node.config.ts test/tenancy/tenancy.node.test.ts`.
- [ ] Confirm RLS + `FORCE RLS` + connector role (no `BYPASSRLS`) on staging; `app.tenant_id` set per transaction; no tool accepts `orgId`/`userId`.
- [ ] Confirm no cross-tenant KV keys (`org:<orgId>:...`), no cross-tenant Durable Object names (`org:<orgId>:user:<userId>`), no cross-company event fan-out, no org mismatch on queue messages, membership re-checked at run time.
- [ ] Record the run (command + result); do not proceed if any cross-tenant check fails.

## 5. Environment separation — NO tenant data shared between environments

- [ ] dev / staging / production are separate Workers, D1 DBs, Hyperdrive configs, **own Neon project/branch**, KV namespaces, Durable Object namespaces, Queues + DLQs, Workflows, secrets, and custom domain.
- [ ] No production tenant data copied into staging/dev; staging uses synthetic tenants; secrets differ per env; Hyperdrive query caching OFF everywhere.
- [ ] Tenant isolation does not rely on environment separation alone; RLS + app.tenant_id + membership re-checks remain.

## 6. Eval gate BEFORE production approval (step-17 automated eval)

- [ ] `eval-staging` job green: `npm run evals` against **staging** `MCP_URL`, `ANTHROPIC_API_KEY` + `MCP_ACCESS_TOKEN` CI secrets.
- [ ] Pass rate not dropped: `pass_rate >= max(MIN_PASS_RATE, evals/baseline.json.pass_rate)`. Release blocked otherwise.
- [ ] (Recommended) record measured `evals/baseline.json.pass_rate` from a real green run in a reviewed PR.
- [ ] Production job `needs: eval-staging`; then **manual approval** on GitHub environment `production`.

## 7. Gradual rollout

- [ ] Prefer Cloudflare **gradual deployments**: upload a version (`wrangler versions upload --env production`) and deploy a small percentage (`wrangler versions deploy <version-id>@N% ...`), e.g. 1% -> 10% -> 50% -> 100%, watching metrics between steps.
- [ ] Or use staging -> production + feature flag; no big-bang cut-over.
- [ ] Keep previous production version available for instant rollback; don't ramp during an incident.
- [ ] Confirm backward-compatible migrations already applied before ramping; no client-breaking tool/schema change in a partial rollout.
- [ ] Stop ramp on error-rate/latency regression (see §9).

## 8. Rollback

- [ ] **Worker code:** roll back to the previous version (`wrangler rollback --env production`, or `wrangler versions deploy <previous-version-id>@100% --env production`; via Cloudflare dashboard Versions). Confirm routing returns to known-good version.
- [ ] **Gradual deployment:** set percentage of bad version to 0% / restore previous version at 100%.
- [ ] **Database:** rollback migration per its down/rollback notes, OR restore snapshot/backup; remember code-rollback does NOT undo schema/data changes; verify no new code writes break old version before schema rollback.
- [ ] **Durable Objects / Queues / Workflows:** in-flight workflows continue on code change; check DLQs; drain or redrive dead-letter queues; no manual DO surgery without a plan; events are idempotent (org,eventId).
- [x] **Practice rollback.** Rehearsed in **staging** on 2026-12-10: rolled back from `b308322a` to the previous version `eb50667b` with `wrangler rollback --env staging`, confirmed smoke checks recovered (well-known doc 200, `/mcp` 401), then redeployed the latest code. Record the rehearsal on every release cadence.
- [ ] Re-run smoke + cross-tenant checks after rollback.

## 9. What to watch in logs & traces after release

Cloudflare Workers **observability** enabled per env; `wrangler tail`; Workers Logs; traces/spans; metrics.

- [ ] **Errors:** Worker exceptions, 5xx, `unhandledrejection`, error rate vs baseline; auth failures (401/403), `-32003`, rate-limit (429).
- [ ] **Latency:** p50/p95/p99 per tool call + overall; cold starts; DB/Hyperdrive query time; Neon pool saturation.
- [ ] **MCP layer:** `tools/list`, `tools/call`, widget `ui://` resource fetch errors; tool error rate per tool; `server/discover`.
- [ ] **Tenant safety:** cross-tenant attempts rejected; `app.tenant_id` set; RLS violations; no org mismatch; membership revocation effects; no cross-tenant KV/DO keys.
- [ ] **Auth:** OAuth token verification, Better Auth errors, JWKS, D1 `AUTH_DB` errors.
- [ ] **Queues:** producer/consumer lag, retries, **dead-letter queues** (`*-dlq`), consumer exceptions; idempotency (no duplicate side effects).
- [ ] **Workflows:** `REPORT_WORKFLOW` instance status, failed/retried steps, `waitForEvent` timeouts, refusals; no stuck instances.
- [ ] **Durable Objects:** `DURABLE_OBJECT` errors, rate-limit denials, storage growth; exact per-user limits.
- [ ] **Steady state:** traffic shape normal; no secret/PII in logs; no unexpected external calls.

## 10. Post-release

- [ ] Smoke test live `/mcp` in claude.ai + Claude Desktop + ChatGPT (see `CROSS-CLIENT-TEST-PLAN.md`).
- [ ] Confirm staging/production data separation intact; no tenant leakage in logs.
- [ ] Update `NOTES.md` (live URL, defence, reflection) and `CHANGELOG.md`. Close release.
