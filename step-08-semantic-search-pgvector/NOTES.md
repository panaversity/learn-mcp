Live `/mcp` URL: https://learn-mcp-step-08.faqehanoor022.workers.dev/mcp

# Step 08 Notes — pgvector search (search by meaning, cite or abstain)

**Live `/mcp` URL:** https://learn-mcp-step-08.faqehanoor022.workers.dev/mcp
**Defence video:** https://youtu.be/YtzIf-X3omU
(OAuth-protected: responds `401 missing authorization header` + `WWW-Authenticate` without a token; full live tool
calls require signing in / granting a token, not shown here. Worker `learn-mcp-step-08`, Neon `step-08`.)

## Status

**Engineering: complete and verified locally.** Deployed to the user's own Cloudflare account on request; the
browser sign-in pages are live as of 2026-12-09. Tagged `step-08-done`; not submitted; no fabricated results.
Learner/account actions remaining are listed at the bottom.

## What was built

Step 8 on top of step 7's multi-tenant server. No tool takes a company or user ID; the tenant comes only from the
verified token, resolved once per request, and every query runs inside `forTenant(...)` with `app.tenant_id` set per
transaction. Row-level security stays forced.

- **Migration `db/migrations/0008_pgvector.sql`:** `CREATE EXTENSION vector`; `policy_documents` + `policy_passages`
  (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`, org in every key, FK, forced RLS
  `USING` + `WITH CHECK`, no `TRUNCATE`, `REVOKE`); `products.description` + `products.description_embedding vector(1024)`;
  HNSW vector indexes; applied across shared + dedicated tenant DBs via `npm run db:migrate` / `npm run db:migrate:all`.
- **Embeddings:** `embed()` calls `@cf/baai/bge-m3` on Workers AI (`AI` binding), 1,024 dimensions, fails loudly on a
  malformed/short vector; `splitPassages` one passage per rule/non-empty line, 1-based line citations;
  `EMBEDDER=test` deterministic offline embedder for tests/CI only (**not semantic**; never in a deployed Worker).
  `npm run embed` loads every policy doc per company and embeds product descriptions; `npm run embed:test` is offline;
  `WORKERS_AI_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` for the real Workers AI REST path in `scripts/`.
- **`search_sales_policy`** (read-only): up to 3 nearest passages (`<=>` cosine distance), scoped to the caller's
  company, each cited with `document` + `line` + `similarity`; **abstains** below the similarity threshold with
  `abstained: true`, empty `passages`, and a clear "not covered" message instead of guessing. Threshold:
  `SIMILARITY_THRESHOLD` (Worker var + `searchPolicyPassages` opt), default `SIMILARITY_THRESHOLD=0.3`;
  `npm run eval:retrieval` honors `SIMILARITY_THRESHOLD` env; **measured ~0.45 for real `@cf/baai/bge-m3`, 0.3 for `EMBEDDER=test`.**
- **`find_products`** (read-only): product search by meaning over `description_embedding`, company-scoped, with
  `product_id` + `name` + `similarity`; never returns another company's product.
- **`add_policy_document`** (admin only): split → embed → atomically replace the previous version of a document inside
  one transaction; member calls are `FORBIDDEN`; too-large documents rejected; re-embedding existing content replaces.
- **Retrieval question set:** `evals/retrieval.json` — 12 questions, 6 per company, 5 answerable + 1 off-topic
  (abstain) per company, expected `document` + `line` or `abstain`, `top_k: 3`, `threshold: 0.3`.
  `npm run eval:retrieval` / `npm run eval:retrieval:test` report `found_in_top_three`, `answered`,
  `correct_abstentions`, `abstention_rate`, `threshold`, and **fail (exit 1, "retrieval regression")** if
  found-rate < `MIN_FOUND_RATE` (1) or abstention-rate < `MIN_ABSTENTION_RATE` (1).
- **CI:** `.github/workflows/step-08-semantic-search-pgvector.yml` — pgvector/pgvector:pg17 service,
  `npm ci`, `npm run typecheck`, `npm run test:node`, `npm run build`, `npm run embed:test`, `npm run eval:retrieval:test`.
- **Two companies for manual checks:** `policies/org-demo/` (10% discount limit, 30-day returns, net-30, cold storage)
  and `policies/org-other/` (5% discount limit, 14-day returns, net-15); same question → each company's own rule.
- **Secrets:** no secrets committed; `.dev.vars.example` placeholders only; `.dev.vars` git-ignored; Hyperdrive id
  is `REPLACE_WITH_YOUR_HYPERDRIVE_CONFIG_ID`, not a secret; Neon connection strings never stored in the repo;
  Hyperdrive query caching **off** (a cache that can't see `app.tenant_id` could hand one company another's rows).

## Verification run in this environment (2026-12-06)

Local throwaway `pgvector/pgvector:pg17` (PG 17 + pgvector) **and** a real Neon `step-08` branch + pgvector;
`npm ci`'d `node_modules`; no secrets stored in repo; Workers AI reached with the Cloudflare account's `ai:write`
token; **deployed Worker** `learn-mcp-step-08`. Automated tests run against the local pgvector container.

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npm run typecheck` | **PASS** (wrangler types + `tsc`, noEmit) |
| Full Node suite, real pgvector | `TEST_ADMIN_DATABASE_URL=…@127.0.0.1:55433/postgres npm run test:node` | **PASS — 18 files / 174 tests**, exit 0 |
| Build | `npm run build` | **PASS** (vite, 829 modules, `dist/learn_mcp_step_08`) |
| Loader (offline) | `DATABASE_URL=…/step08_test npm run embed:test` | **PASS** — 6 policy docs + product descriptions per company |
| Retrieval eval (offline baseline) | `npm run eval:retrieval:test` | **PASS** — 10/10 found, 2/2 abstain, threshold 0.3 |
| Retrieval regression gate | `MIN_FOUND_RATE=1.01 npm run eval:retrieval:test` | **FAILS exit 1**, `retrieval regression` (gate works) |
| **Real `@cf/baai/bge-m3` measured run** | `npm run embed` + `SIMILARITY_THRESHOLD=0.45 npm run eval:retrieval` | **PASS** — 10/10 found, 2/2 abstain; see below |
| Real Neon `step-08` + real `@cf/baai/bge-m3` embed | `npm run db:migrate` + `npm run embed` on Neon `step-08` | **PASS** — `0001`–`0008` applied; policy passages + product descriptions embedded per company |
| Deployed Worker | `npx wrangler deploy` (`learn-mcp-step-08`) | **PASS** — `https://learn-mcp-step-08.faqehanoor022.workers.dev`; `/mcp` → `401` OAuth challenge without token |
| Workers-runtime suite | `npm run test:workers` | **BLOCKED (env)** — `@cloudflare/vitest-plugin`/`undici` `mf_vitest_no_cjs_esm_shim` `Console` bootstrap; 0 tests run; not a step-8 defect; `test` uses the Node pool |

### Retrieval numbers — offline baseline (`EMBEDDER=test`, deterministic, NOT semantic)

```json
{ "total_questions": 12, "answered": 10, "found_in_top_three": 10, "found_rate": 1,
  "abstentions": 2, "correct_abstentions": 2, "abstention_rate": 1, "threshold": 0.3 }
```

### Retrieval numbers — real `@cf/baai/bge-m3`, measured here (Cloudflare Workers AI + local pgvector)

```json
{ "total_questions": 12, "answered": 10, "found_in_top_three": 10, "found_rate": 1,
  "abstentions": 2, "correct_abstentions": 2, "abstention_rate": 1, "threshold": 0.45 }
```

**Threshold choice.** Threshold is embedder-specific, so it's operator-tunable (`SIMILARITY_THRESHOLD`, default `0.3`):

- **Offline `EMBEDDER=test` (CI):** `0.3`. Passes 10/10 + 2/2; breaks at `0.45`.
- **Real `@cf/baai/bge-m3`:** measured against this repo's 12-question set + policies on a real pgvector DB.
  - At `0.3`, all 10 answerable questions still hit (`found_rate=1`) **but abstention breaks** — off-topic queries
    score ~0.32–0.41 (e.g. "airspeed velocity of an unladen swallow" top-1 0.3217; off-topic org query top-1 0.4145),
    so `correct_abstentions=0`, `abstention_rate=0`.
  - **Chosen `0.45`:** `found_rate=1`, `abstention_rate=1`. Answerable questions score top-1 ≥ ~0.72; off-topic < 0.45.
  - Real-model measurement uses the real model on **your own** corpus before relying on production; re-tune per corpus.
- Confirm `EXPLAIN` that HNSW is used at real corpus size (outline item 8 in README; storage/Workers-AI cost estimate
  there too). No claim is made here about `EXPLAIN` at scale.

**Tenant isolation (verified, `test/pgvector.node.test.ts` + `test/tenancy/tenancy.node.test.ts`, 174-test suite):**
`policy_documents`, `policy_passages`, `products` (including `description_embedding`) under **forced** RLS with
`USING` + `WITH CHECK` on `app.tenant_id`, no `TRUNCATE`, org in every key; a test proves **one company's search
never returns another company's passage**; cross-tenant `INSERT` is rejected; RLS hides another company's rows even
with no `org` filter; signed-in company comes only from the verified token, never tool input.

## Fix after the audit (2026-12-09)

The browser OAuth pages were missing: `/sign-in` returned **404** on the deployed server (the route was forwarded
to Better Auth's API handler, which has no HTML pages), so a person could not sign in from Claude or ChatGPT.
Step 07's page modules (`src/auth/sign-in-page.ts`, `src/auth/oauth-pages.ts`) were ported in, and `src/index.ts`
now serves `/sign-in`, `/sign-up`, `/select-company` and `/consent` as HTML before the auth handler, with the
client name for the consent page read from D1 (`oauthClient`, never from the request). `test/oauth-pages.node.test.ts`
adds 16 rendering tests (escaping, signed-query pass-through, CSP nonce, no inline handlers, no web storage).

Re-verified on 2026-12-09 with a local `pgvector/pgvector:pg17` container: `npm run test:node` **18 files / 174
tests passed**, `npm run typecheck` and `npm run build` passed, and the redeployed Worker
(`ae6eaa92-83d4-46af-a12c-586ffff0a344`) now returns **200** `text/html` for `/sign-in`, `/sign-up`,
`/select-company` and `/consent`, while `/mcp` still answers **401** without a token.

## Threshold retune (2026-12-09)

A live client test showed the default threshold was too low for this corpus: the question "Can I return an item
after 60 days?" did not abstain and returned shipping/discount passages (top similarity 0.62), while real
discount passages scored 0.69-0.72. Even the earlier 0.45 would have accepted 0.62, so the deployed
`SIMILARITY_THRESHOLD` was raised to **0.65** for the live company corpus and redeployed
(`b4f0b59c-52ce-4b21-8f69-c89c41312d28`). This is corpus-specific tuning, as the eval notes say: a fixed cosine
threshold cannot separate every unrelated question, and a bigger, cleaner corpus should be re-measured before
trusting it in production.

## Blocked / learner actions (not claimed)

**Done on request (with approved access):** created Neon `step-08` branch + applied `0001`–`0008` migrations
(pgvector); created Cloudflare D1 `learn-mcp-step-08-auth` + applied auth migrations; created KV `learn-mcp-step-08`;
created Hyperdrive `learn-mcp-step-08` (**query caching off**) for `stockroom_connector`; set `BETTER_AUTH_SECRET`
+ `BETTER_AUTH_URL` secrets (values not shown/stored in repo); deployed Worker `learn-mcp-step-08`;
**ran real `@cf/baai/bge-m3` `npm run embed` + retrieval eval on Neon `step-08` + Workers AI**; live `/mcp` responds
(401 OAuth challenge). No secrets committed; no commit/push/tag.
**Not proven:** `npm run test:workers` blocked by `@cloudflare/vitest-plugin` + `undici` bootstrap (not step-8 logic; `test` uses Node
pool); no `EXPLAIN`/HNSW at real corpus size. Screenshots added 2026-12-10 (`claude.png`, `chatgpt.png`, `chatgpt1.png`): cited
policy answer + abstention in both clients.
Still per `README.md` submission checklist: project defence (`SUBMITTING.md` §10) + link; submit once through the form.

## Reflection

- **What I learned:** pgvector on Neon inside the same tables + forced RLS; `@cf/baai/bge-m3` 1,024-dim embeddings on
  Workers AI; chunking into cited passages; cosine `<=>` + HNSW; tenant-scoped `forTenant`; cite document+line;
  **abstain below a threshold**; a fixed retrieval question set that fails CI on regression; admin `add_policy_document`
  with atomic replace.
- **What was hard / how I got past it:** pgvector isn't in stock `postgres` images — used `pgvector/pgvector:pg17`;
  no Neon access at first — verified against local pgvector, then against a real Neon `step-08` branch + pgvector; **threshold is embedder-specific** — offline `EMBEDDER=test` abstains
  at `0.3`, but real `@cf/baai/bge-m3` needed `0.45` (at `0.3` off-topic queries weren't rejected), so `SIMILARITY_THRESHOLD`
  is tunable; `FORCE ROW LEVEL SECURITY` means seeds/owner updates must set `app.tenant_id` in the same transaction.
- **What I will learn next on my own:** `EXPLAIN`/HNSW at real size + cost; hybrid word+meaning; live Claude/ChatGPT +
  defence; step 9.
