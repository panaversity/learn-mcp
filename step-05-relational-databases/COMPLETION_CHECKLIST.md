# Step 05 Completion Checklist

**STATUS: NOT COMPLETE.** Source-level checks and recorded local evidence are listed; many acceptance items are UNVERIFIED or PENDING. **No `step-05-done`. No live Neon / Cloudflare / live MCP / Workers-runtime evidence added in this cleanup. No claim Step 05 is complete. No secret values in this file.** This checklist does not run migrations, provision resources, change secrets, deploy, or contact Neon/Cloudflare.

---

## What is actually verified (source-level + recorded local evidence)

- [x] Source code inspection of `src/`, `src/sales/`, `src/auth/`, `src/tenant/`, `src/tools/`, `db/`, `migrations/`, `test/`.
- [x] **Five** Neon migrations `db/migrations/0001..0005`, zero-padded, applied once in sorted order, `BEGIN/COMMIT/ROLLBACK`, `schema_migrations`; recorded `evidence/migrations.log`, `evidence/schema-verify.log`. Not re-run; actual Neon not contacted.
- [x] Migration runner `db/migrate.mjs` (`npm run db:migrate`): `DATABASE_URL` env-only, required, never printed; no hardcoded creds; `pg.Client`; `client.on("error")` + `redact()`; `redact()` on `migration failed`; never logs `err.query`/`err.parameters`/`connectionString`; `schema_migrations`; sorted `*.sql`; bound `$1`; per-file transaction; `client.end`. **Not run in this cleanup.**
- [x] Read-only, parameterized, tenant-scoped tools `describe_schema`, `answer_business_question`, `compare_designs`; fixed SQL; no model SQL; `.strict()`; no org/user IDs; `org_id` from verified caller; `WHERE org_id=$1`; `withCompanyDb` `BEGIN READ ONLY` + `ROLLBACK`; `readOnlyHint`. `list_company_members` retained (admin re-check; org-bound). **No DB-level RLS in step-5 migrations; no read-only DB role enforced; step-6.**
- [x] `answer_business_question` `from`/`to` strict valid calendar dates `YYYY-MM-DD` (optional; `z.iso.date()` + runtime check); still bound `$2::date`/`$3::date`; SQL unchanged; tenant unchanged. Focused tests `test/sales-dates.node.test.ts`.
- [x] `compare_designs` actual behavior documented: `customer_details` only; org-scoped `LIMIT 25`; `staging.flat_sales` vs `customers`. Not "same question against both".
- [x] `staging.flat_sales` created empty by `0001`; `0005` seeds two `org-demo` rows; no `A;B`; no year; no anomaly data committed. `staging.flat_sales` no unique constraint; `ON CONFLICT DO NOTHING` in `0005` has no matching conflict target and cannot prevent duplicates; protected only by `schema_migrations`. No uniqueness invented; migration history not changed.
- [x] `order_items_1nf` created empty by `0002`; not populated; not used; not exposed.
- [x] No hardcoded credentials in tracked Step 05 files (scanned; values not displayed). `.dev.vars` untracked + gitignored; `.dev.vars.example` placeholders; `.gitignore` `.dev.vars`, `.dev.vars.*`, `!.dev.vars.example`, `dist/`, `.wrangler/`, `node_modules/`, `*.log`. `.dev.vars` not read for values; not modified; no secret rotated. **`vite build` no longer copies `.dev.vars` into `dist/`** (`vite.config.ts` `block-dev-vars-copy`); source `.dev.vars` untouched. Verified `dist/learn_mcp_step_05/` has no `.dev.vars`/`.dev.vars.*` after `npm run build`.
- [x] `wrangler.jsonc` inspected; no provisioning. Worker `learn-mcp-step-05`; `main src/index.ts`; `compatibility_date 2026-11-29`; `$schema`; D1 `AUTH_DB` `learn-mcp-step-05-auth` `database_id 80b5a077-166a-4c91-84b4-8702ba09acf0` `migrations_dir migrations`; **no `preview_database_id`; no KV; no Hyperdrive; no `account_id`; no `vars`; no `route`.** `observability.enabled`. **Actual Cloudflare provisioning not verified.**
- [x] Git inspected read-only. No tracked diff in Step 05; no staged diff; only untracked `claude.jpeg`, `chatgpt1.jpeg`. No `step-05-done`. **No commit/push/tag/reset.**
- [x] Recorded local evidence reviewed. `evidence/local-final-typecheck.log` (typecheck), `evidence/local-final-node-tests.log` (`test:node` 48/48, recorded), `evidence/node-tests-phase3.log`, `evidence/node-tests-phase2.log`, `evidence/local-final-build.log`, `evidence/vite-build-phase*.log`, `evidence/typecheck-phase*.log` (older), `evidence/migrations.log`, `evidence/schema-verify.log`, `evidence/removed-step04-kv-notes/*`. **`evidence/*.log` gitignored + untracked; only `evidence/removed-step04-kv-notes/*` tracked.** Recorded evidence not re-verified runtime. `typecheck-phase*`/`vite-build-phase*` older superseded.
- [x] `npm run typecheck`, `npm run test:node`, `npm run build` re-run locally in this cleanup (no `npm test`, no DB, no `DATABASE_URL`, no provisioning, no `wrangler` beyond `wrangler types`, no `vite build` provisioning); actual results in change report. **Not claiming Step 05 complete.**
- [x] `NOTES.md`, `TESTING_GUIDE.md`, `CLAUDE_DESKTOP_TEST.md`, `COMPLETION_CHECKLIST.md` corrected to match implementation + evidence.

---

## `wrangler.jsonc` + secrets (inspect only; never print values; no `wrangler` run here)

- Worker `learn-mcp-step-05`; D1 `AUTH_DB` `learn-mcp-step-05-auth` `80b5a077-166a-4c91-84b4-8702ba09acf0`; `migrations_dir migrations`.
- `DATABASE_URL` secret (server-side; never in `wrangler.jsonc`, never logged, never a tool input; never printed). `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, optional `BETTER_AUTH_TRUSTED_ORIGINS`. `DATABASE_URL`/`BETTER_AUTH_*` via `.dev.vars` local / `wrangler secret` deployed. **Secret presence on Cloudflare/Neon NOT re-verified.**
- `BETTER_AUTH_SECRET`: `<SET_LOCALLY_DO_NOT_COMMIT>`
- `DATABASE_URL`: `<SET_LOCALLY_DO_NOT_COMMIT>`
- `BETTER_AUTH_URL`: `<SET_LOCALLY_DO_NOT_COMMIT>`
- `BETTER_AUTH_TRUSTED_ORIGINS`: `<SET_LOCALLY_DO_NOT_COMMIT>` (optional)
- **No secret value in any tracked file.** Previously hardcoded `BETTER_AUTH_SECRET` removed. `.dev.vars` not modified; no rotation.

---

## UNVERIFIED / PENDING (not done; not run in this cleanup; no invented evidence)

- [ ] Neon **branch identity** cannot be established safely; `step-05` claim not verified; configured `DATABASE_URL` host/branch not printed. **BLOCKED.**
- [ ] Migrations applied + replayable on a **fresh Neon branch**; `schema_migrations` on actual Neon; DB role/`sslmode`/read-only at DB; no cross-tenant rows. Not run (migrations forbidden). Recorded `evidence/migrations.log`/`schema-verify.log` not independently re-verified. **Not claiming `step-05`.**
- [ ] `npm run db:migrate` (Neon) + `wrangler d1 migrations apply learn-mcp-step-05-auth --local/--remote` not run. D1 remote not verified.
- [ ] **`npm test` (Workers runtime `vitest run` + `@cloudflare/vitest-plugin`, in-memory D1; no `DATABASE_URL` in miniflare)** not run; no passing evidence. `test/auth.test.ts` + `test/cimd.test.ts` + Workers tests unproven. **Not run.**
- [ ] Workers-runtime / live Neon / **live MCP verification** not performed. `/mcp` `https://learn-mcp-step-05.faqehanoor022.workers.dev/mcp`, OAuth/CIMD live, read-only results org-scoped, `401/403`, not contacted. **BLOCKED.**
- [ ] Cloudflare account, `wrangler secret put BETTER_AUTH_SECRET/DATABASE_URL/BETTER_AUTH_URL`, deployed `learn-mcp-step-05`, D1 provisioning, `wrangler deploy`, `wrangler d1 create`. **Not run; not verified.**
- [ ] Screenshots **`claude.png` + `chatgpt.png`** not present. Currently untracked `claude.jpeg` + `chatgpt1.jpeg`. Not a substitute; not created; content/privacy not checked; not committed.
- [ ] **`step-05-done` tag + submission.** Not created; not pushed.
- [ ] Fork synced; only Step 05 changed. (Separate repo state; not part of this cleanup.)

---

## Original manual instructions (NOT performed; do not run for this audit; no provisioning)

1. **D1**: create `learn-mcp-step-05-auth` and apply `migrations/0001_better_auth.sql` + `0002_rate_limit.sql` (`wrangler d1 migrations apply ... --local/--remote`). `database_id` in `wrangler.jsonc` currently `80b5a077-...`; **no `REPLACE_WITH_YOUR_D1_DATABASE_ID` placeholder; not verified on Cloudflare.**
2. **Neon**: create branch `step-05`, `DATABASE_URL` connection string as `<SET_LOCALLY_DO_NOT_COMMIT>`; `DATABASE_URL=... node db/migrate.mjs`. **Not run.**
3. **`.dev.vars`**: `BETTER_AUTH_SECRET` `<SET_LOCALLY_DO_NOT_COMMIT>`, `BETTER_AUTH_URL`, `DATABASE_URL` `<SET_LOCALLY_DO_NOT_COMMIT>`. Never commit; `.dev.vars` not modified. `vitest.config.ts` uses a **test-only** `BETTER_AUTH_SECRET` (not a real secret; not printed here).
4. **Secrets**: `wrangler secret put BETTER_AUTH_SECRET`, `wrangler secret put DATABASE_URL`, `wrangler secret put BETTER_AUTH_URL`. **Not run.**
5. **Local checks**: `npm install`, `npm run typecheck`, `npm test`, `npm run dev`. **`npm test` not run in this cleanup.** `npm run test:node` safe + `npm run typecheck` + `npm run build` run.
6. **Deploy**: `wrangler deploy`. **Not run.** `/mcp` URL after deploy; not verified.
7. **Clients**: Claude Desktop + ChatGPT streamable-http; screenshots `claude.png` + `chatgpt.png`. **Not verified.**
8. **Git**: review diff; commit; tag `step-05-done`; push. **Not done.**

---

## Known documentation corrections applied (see change report)

- Removed hardcoded `BETTER_AUTH_SECRET`; placeholder `<SET_LOCALLY_DO_NOT_COMMIT>`.
- Removed stale `REPLACE_WITH_YOUR_D1_DATABASE_ID`; `REPLACE_WITH_YOUR_DEPLOYED_URL`; `REPLACE_WITH_DATE`.
- Removed contradictory `wrangler d1 create`/`apply --remote`/`wrangler secret put`/`wrangler deploy` as "already done"; marked pending/not-run.
- Corrected `flat_sales` / `order_items_1nf` populated/anomaly claims; `compare_designs` actual comparison; `ON CONFLICT DO NOTHING` issue; evidence tracked vs ignored; screenshot filenames (`claude.png`/`chatgpt.png` vs `claude.jpeg`/`chatgpt1.jpeg`); `npm test` not evidence; Neon/CF/live-MCP not verified; **not complete.**

## Step-04 KV remnants

Step-04 KV notes removed from Step 05 (`NOTES` KV binding removed; `AUTH_DB` retained). `evidence/removed-step04-kv-notes/*` are copies inside Step 05. **No Step 04 modified.** Vestigial `tenantNote*` helpers in `src/tenant/tenant.ts` unused by sales.
