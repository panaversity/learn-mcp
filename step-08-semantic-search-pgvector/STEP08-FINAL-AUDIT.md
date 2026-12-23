# Step 08 — Final Audit and Verification

Audit date: 2026-12-05.
Scope: `step-08-semantic-search-pgvector` only. No other step was modified, deployed, or migrated remotely. No commits, pushes, tags, secret changes, or cloud resources were created.

## Overall verdict

**READY FOR DEPLOYMENT REVIEW — WITH EXPLICIT ENVIRONMENT BLOCKERS FOR THE LIVE PORTIONS**

The Step-08 code and migrations are complete and now verified against a **real PostgreSQL 17 + pgvector 0.8.7** database:
typecheck, production build, the full Node test suite (17 files / 158 tests, including the required cross-tenant
"one company's search never returns another company's passage" proof), the offline `embed` loader, and the
12-question retrieval eval all pass.

What still cannot be proven **in this sandbox** (and is not faked below): the **real `@cf/baai/bge-m3` measured
run** (no Workers AI token/account), the **Workers-runtime Vitest project** (local plugin bootstrap failure,
unrelated to Step-08 code), and all **deployment/client** items (deploy, live `/mcp`, Claude/ChatGPT screenshots,
project defence, tag, submission). Those are learner/account actions, not code defects.

## Final verdict (documentation closeout, 2026-12-05)

This closeout changed **no source, tests, dependencies, migrations, or other steps**; it only updated this file.

| Area | Verdict |
| --- | --- |
| **Core implementation** | **PASS** — migration + pgvector `vector(1024)`, forced RLS, org-in-every-key, `search_sales_policy`, `find_products`, admin `add_policy_document`, cite-or-abstain, tenant isolation; typecheck + build + Node suite green. |
| **Real pgvector Node verification** | **PASS — 17 files / 158 tests**, exit 0, against `pgvector/pgvector:pg17` (PG 17.12, pgvector 0.8.7). |
| **Workers runtime tests** | **BLOCKED — 0 tests executed.** `@cloudflare/vitest-plugin@1.10.0` + `undici` `mf_vitest_no_cjs_esm_shim` `Console` bootstrap failure; **not** a test failure; **not** Step-08 logic; no safe Step-08-local fix (see investigation). |
| **Real BGE-M3 measurement** | **BLOCKED** — no Workers AI token/account. Offline `EMBEDDER=test` numbers are **not** semantic measurements. |
| **Deployment & live-client evidence** | **NOT RUN** — no deploy, no live `/mcp`, no Claude/ChatGPT screenshots, no defence/tag/submission. |

### Closeout scope & restoration
- **Original `package.json` and `package-lock.json` were restored** (from pre-experiment backups) and `npm install`
  re-run. Verified `git diff` on both is empty; pinned **`@cloudflare/vitest-plugin@1.10.0`**; **`bufferutil`**
  not present.
- **No permanent dependency changes were kept.** Experiments (`bufferutil@4.2.0`, `@cloudflare/vitest-plugin@1.10.3`)
  were reverted. Pinned-`1.10.0` baseline re-verified.
- **Offline vs real embeddings are distinct.** `EMBEDDER=test` uses the deterministic `testEmbed` (1,024-dim,
  **not semantic**); the 10/10 + 2/2 retrieval result and regression gate are an **offline regression baseline**,
  not real `bge-m3` quality. **Real measured `@cf/baai/bge-m3`** remains **BLOCKED** and is never claimed.

## Files inspected

- Repository instructions: `AGENTS.md`.
- Step instructions/config: `README.md`, `NOTES.md`, `package.json`, `wrangler.jsonc`, `tsconfig.json`,
  `vite.config.ts`, `vitest.config.ts`, `vitest.node.config.ts`, `.dev.vars.example`.
- Source: `src/index.ts`; `src/sales/embed.ts`, `pgvector.ts`, `sales.ts`, `db.ts`, `query-check.ts`;
  `src/tenant/tenant.ts`, `router.ts`; `src/auth/*`.
- Data: `db/migrations/0006_row_level_security.sql`, `0008_pgvector.sql`, `db/migrate.mjs`,
  `db/migrate-all.mjs`, `policies/org-demo/*`, `policies/org-other/*`, `evals/retrieval.json`.
- Scripts: `scripts/embed.mjs`, `scripts/eval-retrieval.mjs`.
- Tests/harness: `test/embeddings.node.test.ts`, `test/pgvector.node.test.ts` (new),
  `test/setup-postgres.mjs`, `test/global-setup.ts`, `test/setup-node.ts`, `test/db-vitest.ts`,
  `test/pg-client.ts`, `test/apply-migrations.ts`, `test/rls.node.test.ts`, `test/*.node.test.ts`.

## Files changed in this audit

Only Step-08 files were touched.

| File | Change | Why |
| --- | --- | --- |
| `src/sales/embed.ts` | Removed silent fallback to the test embedder when no `AI` binding is present; now throws "AI binding is not configured". Test embedder is opt-in (`opts.test`). | A deployed Worker without `AI` used to return non-semantic vectors that looked like working search. Fail loudly instead. |
| `src/index.ts` | Wired `EMBEDDER` into the Worker: `embed(env.AI, text, { test: isTestEmbedder(...) })`. Added `EMBEDDER?: string` to the env interface. | The `EMBEDDER=test` switch existed only in scripts; tests/CI need it inside the Worker path too. |
| `wrangler.jsonc` | Added `"vars": { "EMBEDDER": "" }` with a comment: empty = real bge-m3, `test` = offline. | Documents/activates the embedder switch; never `test` in a deploy. |
| `scripts/embed.mjs` | Implemented the real Workers AI REST path (`WORKERS_AI_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`); embeds **product descriptions** as well as policy passages; validates 1024 dims; `--test`/`EMBEDDER=test` offline path. | `find_products` had no way to populate `description_embedding`; real measured run was previously unimplemented. |
| `scripts/eval-retrieval.mjs` | Added the real Workers AI REST path and a `--test` flag; validates vector dims. | Real measured eval was previously hard-coded to throw. |
| `package.json` | Added `embed:test` and `eval:retrieval:test` scripts. | No-token, no-network offline runs for tests/CI. |
| `db/migrations/0008_pgvector.sql` | Added `SELECT set_config('app.tenant_id','org-demo',true)` before the sample-product `description` seed, plus an org/document index on `policy_passages`. | **Real bug:** `products` has `FORCE ROW LEVEL SECURITY`; without the tenant set in the same transaction the owner-side seed `UPDATE` silently matched **0 rows**, so sample products had no descriptions and `find_products` returned nothing after a fresh migrate. The index supports the org+document join/delete. |
| `test/setup-postgres.mjs` | Admin pre-creates the `vector` extension (superuser) before migrations; test role URLs are derived from `TEST_ADMIN_DATABASE_URL`'s host/port; `TEST_DB` renamed `step06_test` → `step08_test`. | `vector` is not a trusted extension, so a NOSUPERUSER owner cannot create it locally (Neon's branch owner can). Deriving the host/port lets the harness target the pgvector container. |
| `.dev.vars.example` | Added `CLOUDFLARE_ACCOUNT_ID` and documented the offline scripts. | The REST embed scripts need the account id (not a secret). |
| `test/embeddings.node.test.ts` | Updated the no-binding test to assert the loud failure and opt-in test embedder. | Matches the new `embed()` behavior. |
| `test/pgvector.node.test.ts` | **New** real-DB/pgvector suite: `vector(1024)` columns, forced RLS, no TRUNCATE, HNSW index, product-description seed, cite-or-abstain, `find_products`, MCP wiring/annotations/no tenant inputs, admin-only atomic replace, and the required cross-tenant isolation proof. | README explicitly requires "a test that one company's search never returns another company's passage"; none existed. |
| `worker-configuration.d.ts` | Regenerated by `npm run typecheck` (`wrangler types`) because of the new `EMBEDDER` var. | Generated file, kept in sync. |

> Pre-existing, not from this audit: `NOTES.md` and many `test/*.node.test.ts` / `vitest.node.config.ts` edits, and untracked `test/db-vitest.ts`, `test/setup-node.ts`, `test/embeddings.node.test.ts`, `evidence/`. These were already present; they were not reverted.

## Requirement-by-requirement status

Status legend: **PASS** = implemented and verified here; **PASS (offline)** = verified with the deterministic
embedder, real model blocked; **BLOCKED (env)** = cannot run in this sandbox; **N/A** = learner/account action.

### What you will build (README)

| Requirement | Status | Evidence |
| --- | --- | --- |
| Migration enables pgvector; adds `policy_documents` + `policy_passages` (`org_id`, document, line, content, `embedding vector(1024)`) | **PASS** | `test/pgvector.node.test.ts` asserts `vector(1024)` for `policy_passages.embedding` and `products.description_embedding`; extension present. |
| `products` embedding column for descriptions | **PASS** | Same test; migration adds `description` + `description_embedding vector(1024)`. |
| Forced RLS on new tables, company in every key | **PASS** | Test asserts `relrowsecurity` + `relforcerowsecurity` true for both tables; cross-tenant read/insert tests. |
| HNSW vector index | **PASS** | Test asserts an `hnsw` index exists. |
| Policies for two companies (discounts, returns, credit; one company's discount limit lower) | **PASS** | `policies/org-demo/discounts.txt` = 10%; `policies/org-other/discounts.txt` = 5%; all six files present. |
| `npm run embed` loads passages per company | **PASS (offline)** | `npm run embed:test` loaded 6 policy docs + product descriptions for both orgs, exit 0. Real REST path implemented; live run BLOCKED (env). |
| `search_sales_policy` read-only; ≤3 passages with document + line + similarity | **PASS** | Real-DB test + MCP handler test; `readOnlyHint:true`, `destructiveHint:false`; caps at `SEARCH_LIMIT=3`. |
| Abstains below threshold with a message | **PASS** | Off-topic question returns `abstained:true`, `passages:[]`, `ABSTAIN_MESSAGE`; threshold `0.3`. |
| `find_products` read-only, by meaning, scoped to company | **PASS** | Real-DB test finds the cold-storage product and never org-other's; MCP handler test; annotations asserted. |
| `add_policy_document` admin-only, split, embed, replace previous version atomically | **PASS** | Member denied (`FORBIDDEN`); admin add → `replaced:false`; second add → `replaced:true`, 2 passages; one `forTenant` transaction. |
| `evals/retrieval.json`: 12 questions, 6/company, 5 answer + 1 off-topic, expected doc+line / abstain | **PASS** | File has 12 entries; eval run reports 10 answered + 2 abstain; offline question-set unit test also asserts 12. |
| `npm run eval:retrieval` reports found-in-top-3 + abstention and fails if either drops | **PASS (offline)** | Run: `found_rate:1`, `abstention_rate:1`. Forced regression (`MIN_FOUND_RATE=1.01`) printed "retrieval regression" and exited `1`. Real-model measured run BLOCKED (env). |
| Deterministic test embedder for tests/CI; real model for measured run | **PASS (offline)** | `testEmbed` unit-tested (1024, finite, normalized, stable); `EMBEDDER=test` wired in Worker and scripts; real REST path implemented. |

### Submission checklist — engineering items

| Item | Status | Evidence |
| --- | --- | --- |
| No secrets committed; `.dev.vars.example` only | **PASS** | `.dev.vars` git-ignored; example has placeholders (`WORKERS_AI_API_TOKEN=`, `CLOUDFLARE_ACCOUNT_ID=`, `EMBEDDER=`); no URLs/tokens in source. |
| `evals/retrieval.json` runs in CI; NOTES records the numbers/threshold | **PARTIAL** | The script enforces failure via exit code (verified). **No `.github/` workflow exists in this fork** to invoke it; NOTES has not yet been updated with the new offline numbers (left as learner-owned file). |
| **Tenant isolation:** passages/embeddings under forced RLS, and a test proves one company's search never returns another's passage | **PASS** | New `test/pgvector.node.test.ts`: (a) search as `org-demo` at threshold 0 never contains org-other's text; (b) RLS hides org-other rows even with no org filter; (c) cross-tenant INSERT rejected (WITH CHECK). |
| It works in claude.ai / Claude Desktop; ChatGPT; live `/mcp` | **N/A / BLOCKED (env)** | Requires deployment; not attempted per audit rules. |
| Screenshots `claude.png`/`chatgpt.png`; project defence; `step-08-done`; form | **N/A** | Learner/account actions; not performed. |
| `NOTES.md` starts with live `/mcp` URL; reflection; fork sync | **N/A** | Learner-owned; not performed. |

## Commands run and actual outputs

Environment: Node `v24.22.3`; local Docker container `pgvector-step08` = `pgvector/pgvector:pg17` (PostgreSQL 17.12,
pgvector 0.8.7) on `127.0.0.1:55433`. All DB runs are against this throwaway local container; nothing remote.

### Typecheck

```
> wrangler types && tsc
... Types written to worker-configuration.d.ts
TYPECHECK_EXITCODE=0
```

### Build

```
> vite build
✓ 829 modules transformed.
dist/learn_mcp_step_08/index.js   2,266.11 kB │ gzip: 529.81 kB
✓ built in 2.67s
BUILD_EXITCODE=0
```

### Full Node suite against real pgvector

`TEST_ADMIN_DATABASE_URL=postgresql://postgres:testpass@127.0.0.1:55433/postgres npm.cmd run test:node`

```
··············································································································································

 Test Files  17 passed (17)
      Tests  158 passed (158)
   Duration  47.82s
NODE_TEST_EXITCODE=0
```

This includes the new `test/pgvector.node.test.ts` (migration/RLS/index, cite-or-abstain, `find_products`,
MCP wiring/annotations/no tenant inputs, admin atomic replace, and the cross-tenant isolation proofs) and the
existing RLS/tenancy/constraint suites now running for real instead of skipping.

### Node suite without a pgvector database (graceful skip)

```
[globalSetup] Postgres test DB not available; real-Postgres tests will be skipped. extension "vector" is not available
 Test Files  3 passed | 14 skipped (17)
      Tests  30 passed | 127 skipped (157)
```

Pure-logic tests still pass; DB-backed tests skip cleanly instead of failing. This is why a pgvector-enabled
database was started for the real evidence above.

### Offline loader + retrieval eval

`DATABASE_URL=.../step08_test npm.cmd run embed:test` then `npm.cmd run eval:retrieval:test`

```
embedded org-demo/credit (1 passages)
embedded org-demo/discounts (2 passages)
embedded org-demo/returns (2 passages)
embedded org-demo/products (3 descriptions)
embedded org-other/credit (1 passages)
embedded org-other/discounts (2 passages)
embedded org-other/returns (2 passages)
embedded org-other/products (1 descriptions)

{
  "total_questions": 12,
  "answered": 10,
  "found_in_top_three": 10,
  "found_rate": 1,
  "abstentions": 2,
  "correct_abstentions": 2,
  "abstention_rate": 1,
  "threshold": 0.3
}
```

### Eval regression gate (proves CI failure behavior)

`MIN_FOUND_RATE=1.01 node scripts/eval-retrieval.mjs --test`

```
{ ... "found_rate": 1, "abstention_rate": 1 ... }
retrieval regression
EXITCODE=1
```

### Workers-runtime suite (`npm run test:workers`) — BLOCKED (environment/tooling)

```
[vpw:warn] AI bindings always access remote resources ...
[vitest-plugin] Failed to require ".../@cloudflare/vitest-plugin/dist/pool/bufferutil" ...
TypeError: Cannot destructure property 'Console' of 'require(...)' as it is undefined.
 ❯ node_modules/undici/lib/mock/pending-interceptors-formatter.js?mf_vitest_no_cjs_esm_shim:4:9
 ❯ node_modules/undici/lib/mock/mock-agent.js?mf_vitest_no_cjs_esm_shim:28:38
 ❯ node_modules/undici/index.js?mf_vitest_no_cjs_esm_shim:21:19
 ❯ node_modules/@cloudflare/vitest-plugin/node_modules/miniflare/dist/src/index.js:113849:22
 ❯ var import_undici6 = require("undici");

 Test Files  2 failed (2)
      Tests  no tests
```

The failure is in the `@cloudflare/vitest-plugin`/`miniflare`/`undici` bootstrap **before any test runs**, in
`test/auth.test.ts` and `test/cimd.test.ts` — files untouched by Step 08. Same class of environment issue recorded
for Step 06. Not a Step-08 defect. See **"Workers-runtime bootstrap failure — root-cause investigation"** below.

### Workers-runtime bootstrap failure — root-cause investigation (2026-12-05)

**Reproduction.** Minimal `npx vitest run --config vitest.config.ts test/auth.test.ts` (exit 1, `Tests no tests`).
No Step-08 source is in the stack; nothing in `vitest.config.ts`/`wrangler.jsonc` or any `*.test.ts` is implicated.

**Exact Workers test configuration (unchanged).** `vitest.config.ts`: `cloudflareTest({ remoteBindings: false,
wrangler: { configPath: "./wrangler.jsonc" }, miniflare: { compatibilityDate: "2026-08-22", bindings: {...} } })`;
`testTimeout 15000`; `setupFiles: ./test/apply-migrations.ts`; `exclude: test/**/*.node.test.ts`.
`wrangler.jsonc`: `compatibility_date 2026-11-22`, `AI` binding, Hyperdrive, D1, KV; `no nodejs_compat` flag.
Step-08 contributes no Workers tests of its own — its suite is the `*.node.test.ts` (Node pool).

**Dependency versions (`npm ls`).** `@cloudflare/vitest-plugin@1.10.0` (pinned; peer `vitest ^4.1.0 || ^5.0.0`);
`vitest@4.1.12`; nested `@cloudflare/vitest-plugin/node_modules/miniflare@5.20261127.0-beta`;
top-level `miniflare@5.20261123.1-beta`; `undici@7.30.2` **deduped** at `node_modules/undici`; nested `ws@8.21.0`
(+ top-level `ws@8.22.0`); `bufferutil` **not installed**. Node `v24.22.3`. `@cloudflare/vitest-plugin@1.10.3` is
the latest published patch. Node pool `vitest.node.config.ts` uses plain `defineConfig`, `environment: "node"`,
`globalSetup`, **no Cloudflare pool** → unaffected.

**Which of `bufferutil` vs Undici `Console` is the root cause?** The **Undici `Console` import** is fatal;
`bufferutil` is separate, non-fatal noise.
- `undici/lib/mock/pending-interceptors-formatter.js:4` = `const { Console } = require('node:console')`.
  `require('node:console')` returns `undefined` **under vitest's `?mf_vitest_no_cjs_esm_shim`** transform applied
  to `undici`, so the destructure throws. Call chain: `undici/index.js:21 → lib/mock/mock-agent.js:28 →
  lib/mock/pending-interceptors-formatter.js:4`, loaded by nested `miniflare/dist/src/index.js` `require("undici")`.
  `node:console` exists in plain Node `v24` (`require('node:console').Console` works); the shim in the
  Cloudflare-workers pool is what returns `undefined`.
- **`bufferutil`**: `[vitest-plugin] Failed to require ".../dist/pool/bufferutil"` + `Fallback service failed to
  fetch module` warnings; `ws` treats `bufferutil` as optional. No match for `require("bufferutil")` in the
  plugin's own code. Installing `bufferutil@4.2.0` (loads OK; ships `prebuilds` + `fallback.js`) **removed the
  warnings but NOT the `Console` error**; still `Tests no tests`, exit 1.
- In THIS sandbox `npm` blocks `postinstall` (`install-scripts`, e.g. `node-gyp-build`, `workerd` `install.js`)
  unless approved with `npm install-scripts approve`, a local-environment quirk, not the `Console` root cause.

**Is there a safe Step-08-local config/dependency fix? No.**
- `cloudflareTest(...)` exposes `remoteBindings`, `wrangler`, `miniflare`; there is no `mf_vitest_no_cjs_esm_shim`
  toggle, no externalize-`undici` option, nothing Step-08-side to disable the shim. `setupFiles`/`exclude` don't
  affect plugin bootstrap. Aliasing `undici` would be a hack against a shimmed module the pool re-adds.
- `remoteBindings:false` + `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_*` already set; failure is before
  remote bindings. `test:workers` runs no Step-08 test and doesn't touch pgvector (Node suite covers it).
- Adding `bufferutil` removes noise only. Upgrading `@cloudflare/vitest-plugin` `1.10.0 → 1.10.3` (network
  available) **does not fix it** here: failure mode changes to `Error: [vitest-pool]: Failed to start
  cloudflare-pool worker ... Caused by: Error: write EOF {errno:-4095, code:'EOF', syscall:'write'}` (still `0`
  tests, exit 1), plus blocked `workerd@1.20261201.1` postinstall in this sandbox. Notably `NOTES.md` already
  records `wrangler types write EOF in sandbox`, and the same class was recorded for Step 06.
- **Root cause is environmental/tooling, not Step-08 code.** No changes were kept; `package.json` +
  `package-lock.json` restored to pinned `@cloudflare/vitest-plugin@1.10.0`, and baseline re-verified.

**After restoring original config and reinstalling:** `typecheck` **PASS** (exit 0); `test:node` **PASS 17/158**
(exit 0); `build` **PASS** (exit 0); `test:workers` **BLOCKED** (baseline `Console` error, 0 tests, exit 1);
minimal `test:workers test/auth.test.ts` repro **BLOCKED**. The verified 158 Node tests are unaffected.

**CI requirements (inspected; no workflow created, per instructions).** This fork has **no `.github/`** at all
(no `.github/workflows/*`), and `AGENTS.md`/`SUBMITTING.md` define no CI contract beyond keeping tests +
typecheck + build green. Project scripts provide the checks a CI would call. From the code, a Step-08 CI job
would need to: pin Node `24`, `npm ci`, a **pgvector-enabled** service (`pgvector/pgvector:pg17`, as locally,
with `TEST_ADMIN_DATABASE_URL`; admin must create the non-trusted `vector` extension), allow `postinstall`
(workerd/esbuild; `npm install-scripts approve` where applicable), then run `npm run typecheck`,
`npm run test:node`, `npm run build`, `npm run eval:retrieval:test` (deterministic `EMBEDDER=test`, no network),
and **`npm run test:workers`** — which **cannot be required to pass until the plugin/undici bootstrap issue above
is fixed upstream or in the pinned versions**, and would otherwise be a pre-existing failure. Real-`bge-m3`
measured retrieval is intentionally NOT a CI gate (needs Workers AI; offline `EMBEDDER=test` is the CI path).
No workflow was added.

## Tests: PASS / FAIL / BLOCKED / NOT RUN

### PASS
- `npm run typecheck` — exit 0.
- `npm run build` — exit 0.
- `npm run test:node` (real pgvector) — **17 files / 158 tests, exit 0** (`npm test` == `test:node`).
- `npm run test:node` without pgvector — graceful skip: 3 files / 30 tests PASS, 14 files / 127 skipped.
- `npm run eval:retrieval:test` (offline `EMBEDDER=test`) — 10/10 found, 2/2 correct abstentions, threshold 0.3.
- Retrieval regression gate — exits 1 when below threshold (`MIN_FOUND_RATE=1.01`).
- `npm run embed:test` — 6 policy docs + product descriptions loaded per company.
- Original 158 Node tests re-verified intact after all Workers investigation (nothing kept, nothing broken).

### FAIL
- None in the Step-08 Node/typecheck/build/pgvector checks.
- `npm run test:workers` **exits 1**, but with **0 tests run**; it is a bootstrap failure, classified **BLOCKED**, not a test assertion failure.

### BLOCKED (environment/tooling, not Step-08 defects)
- `npm run test:workers` — `@cloudflare/vitest-plugin`/`undici` `mf_vitest_no_cjs_esm_shim` `Console` bootstrap
  (see investigation); not fixed by `bufferutil`, not by `@cloudflare/vitest-plugin@1.10.3`, no Step-08-local knob.
- Real `@cf/baai/bge-m3` measured eval / live `npm run embed` — no Workers AI token/account in sandbox.
- This sandbox's npm `install-scripts` approval gate for `postinstall` (workerd/esbuild/bufferutil) in the
  experimental dependency tests (original pinned versions restored).

### NOT RUN
- No deploy; no remote/Neon migration; no secrets; no cloud resources; no commit/push/tag.
- Claude/ChatGPT, live `/mcp`, `claude.png`/`chatgpt.png`, project defence, `step-08-done`, form submission.
- `EXPLAIN`/HNSW at real corpus size and cost estimate (threshold provenance) — needs real-model corpus.
- No CI workflow created; `.github/` absent.

## Database and external dependencies

- **Local test DB:** `pgvector/pgvector:pg17` container on `127.0.0.1:55433` (throwaway, created by this audit;
  PostgreSQL 17.12, pgvector 0.8.7). Migrations applied by `test/setup-postgres.mjs`; two companies seeded
  (`org-demo`, `org-other`). No connection string printed.
- **Workers AI `@cf/baai/bge-m3`:** required for the real measured embed/eval and for `add_policy_document` /
  search in production. Not available here (no token, no account). The deterministic `testEmbed` substitutes in
  tests/CI only and is explicitly **not semantic**.
- **Neon + Hyperdrive + D1 + KV + AI bindings:** configured in `wrangler.jsonc`; live state not inspected
  (no deploy/account access).

## Remaining work before a real deployment

1. **Real-model measured run (blocked here):** set `WORKERS_AI_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`, run
   `npm run embed` against the Neon branch, then `npm run eval:retrieval` with the real `bge-m3` and tune
   `SIMILARITY_THRESHOLD` if needed. Record the numbers + threshold in `NOTES.md`.
2. **CI wiring:** add a workflow (or equivalent) that starts a pgvector service and runs
   `test:node` + `eval:retrieval:test`; the script already fails the build on regression. No `.github/` exists here.
3. **Workers-runtime tests:** resolve the `@cloudflare/vitest-plugin` + `undici` bootstrap failure so
   `test:workers` can run. Root cause (see investigation): vitest's `mf_vitest_no_cjs_esm_shim` makes `undici`'s
   `require('node:console')` return `undefined`. **Not Step-08 logic; no safe Step-08-local fix.** Not `bufferutil`
   (adding it removes noise only); not fixed by `@cloudflare/vitest-plugin@1.10.3`. Requires an upstream
   plugin/undici fix or a different verified pinned combination, plus allowing `workerd`/`esbuild` `postinstall`
   in the environment; in this sandbox also blocked by npm `install-scripts`. Until then it stays BLOCKED, not FAIL.
4. **Deploy and client test:** deploy the Worker, confirm `/mcp`, then capture `claude.png` / `chatgpt.png`
   (cited answer + abstention), record the project defence, tag `step-08-done`, and submit.
5. **Threshold provenance:** confirm the `0.3` threshold against the real model at real corpus size and record the
   `EXPLAIN`/HNSW observation and cost estimate (README outline items 8).
6. **Dedicated-tier embedding:** `npm run embed` targets one `DATABASE_URL` (the shared tier). For enterprise
   companies on their own Neon database (step 7 router), run the loader once per dedicated database after
   `db:migrate:all`, or extend the script to iterate the `tenants` table. Shared-tier search/RLS is fully verified.

## Deployment-readiness verdict

**Code: ready for deployment review.** The Step-08 schema, tenant-scoped search, cite-or-abstain behavior,
`find_products`, admin document replacement, deterministic test embedder, offline retrieval baseline, and the
mandatory cross-tenant isolation proof are all implemented and verified against a real pgvector database.

**Live measured behavior: not yet proven** because Workers AI and deployment are unavailable in this environment.
Do not describe the real `bge-m3` retrieval numbers as measured until the run in "Remaining work" item 1 is
completed and recorded honestly in `NOTES.md`.

## Addendum (2026-12-06, "complete step 8" pass)

Re-verified in this environment: `npm run typecheck` PASS; `npm run test:node` against a fresh local
`pgvector/pgvector:pg17` container PASS **17 files / 158 tests**; `npm run build` PASS; `npm run embed:test` PASS;
`npm run eval:retrieval:test` PASS **10/10 found, 2/2 correct abstentions, threshold 0.3**; regression gate
`MIN_FOUND_RATE=1.01` exits **1**. `npm run test:workers` remains BLOCKED (`@cloudflare/vitest-plugin`/`undici`
bootstrap; 0 tests; not a step-8 defect). Real `@cf/baai/bge-m3` measured run remains NOT RUN (no Workers AI
token/account). **CI wiring added:** `.github/workflows/step-08-semantic-search-pgvector.yml`
(pgvector service + `npm ci` + `npm run typecheck` + `npm run test:node` + `npm run build` + `npm run embed:test` +
`npm run eval:retrieval:test`); `evals/retrieval.json` now runs in CI. **NOTES.md** rewritten to record actual
verification, retrieval numbers, threshold, tenant-isolation proof, blocked items, and reflection. No commit/push/tag;
no deploy; nothing remote; no secrets.


### Addendum update (2026-12-06, access granted)

- **Real `@cf/baai/bge-m3` measured run NOW RUN** against Cloudflare Workers AI (existing `ai:write` token; nothing
  printed) + local `pgvector/pgvector:pg17`: `npm run embed` then `npm run eval:retrieval`.
  - At threshold **0.3**: `found_rate=1`, but `correct_abstentions=0`, `abstention_rate=0`, **exit 1** (off-topic
    top-1 similarity ~0.32�0.41).
  - At threshold **0.45**: `found_rate=1`, `abstention_rate=1`, **exit 0** (10/10 found, 2/2 correct abstentions).
  - Answerable questions score top-1 >= ~0.72; off-topic < 0.45. **Real-model chosen threshold = 0.45**; offline
    `EMBEDDER=test` baseline stays **0.3**. NOT a real-corpus `EXPLAIN`/scale measurement.
- **Code change:** `SIMILARITY_THRESHOLD` operator knob. `registerVectorTools(..., { threshold })` (6th optional
  arg; default `SIMILARITY_THRESHOLD=0.3`); `src/index.ts` reads `env.SIMILARITY_THRESHOLD`; added to `Step08Env`;
  `wrangler.jsonc` `vars.SIMILARITY_THRESHOLD=""`; `.dev.vars.example` line; `eval:retrieval` already honors
  `SIMILARITY_THRESHOLD`. `evals/retrieval.json` `threshold:0.3` retained for offline CI. Re-verified
  `npm run typecheck` PASS + `npm run test:node` **17/158 PASS** + offline `eval:retrieval:test` PASS. No secrets.
- **Still not done:** no Cloudflare Worker **deploy** (no reachable Neon DB for Hyperdrive in this sandbox; no public
  URL); no remote Neon; `test:workers` still blocked; screenshots/defence/tag/submit; `EXPLAIN` at scale; no commit/push.


### Addendum (2026-12-06, access granted -> deployed)

With approved access, completed real provisioning + deploy (nothing printed; no secrets in repo; no commit/push/tag):

- **Neon:** created branch `step-08` (project `cold-bonus-45797050`, `aws-us-east-2`; no `step-07` branch existed ->
  parent `step-06`); `npm run db:migrate` applied `0001`-`0008` incl. `0007_tenants_company_settings.sql` +
  `0008_pgvector.sql` (pgvector `vector(1024)`, forced RLS); real **`@cf/baai/bge-m3` `npm run embed`** on Neon
  `step-08` + Cloudflare Workers AI; retrieval eval on Neon `step-08` **`found_rate=1`, `abstention_rate=1`, threshold 0.45**.
- **Cloudflare:** D1 `learn-mcp-step-08-auth` (`wrangler d1 migrations apply --remote` 0001+0002); KV `learn-mcp-step-08`;
  Hyperdrive `learn-mcp-step-08` (`--caching-disabled`, connector `stockroom_connector`, no connection string in repo);
  secrets `BETTER_AUTH_SECRET` + `BETTER_AUTH_URL` (not shown); `wrangler deploy`.
- **Live:** Worker `learn-mcp-step-08` -> `https://learn-mcp-step-08.faqehanoor022.workers.dev`;
  `POST /mcp` -> **`401 {"error":...missing authorization header"}` + `WWW-Authenticate`** (OAuth); not a live
  authenticated tool call; `npm run test:workers` still blocked; no screenshots/defence/tag/submit.
- **Config:** `wrangler.jsonc` filled real D1/Hyperdrive/KV ids; `SIMILARITY_THRESHOLD="0.45"` (measured; real bge-m3);
  `EMBEDDER=""`. Re-verified `npm run typecheck` + `npm run test:node` **17/158** + offline `eval:retrieval:test`.
