# Step 08 Notes — pgvector search (PARTIAL)

## Status: PARTIAL / BLOCKED
**Not verified, not deployed, not committed.** Required official pieces are implemented locally; **pgvector + Workers AI runtime checks could NOT be executed in this sandbox.** No fabricated results.

Implemented (not verified end-to-end):
- migration `0008_pgvector.sql`: `CREATE EXTENSION vector`; `policy_documents`+`policy_passages` (org_id,document_id,line,content,embedding vector(1024); org in key; FK org; FORCE RLS USING+WITH CHECK; no TRUNCATE); `products.description`+`description_embedding vector(1024)`; HNSW vector indexes; applied across tenant DBs via step-7 `db:migrate:all`.
- `embed()` `@cf/baai/bge-m3` 1024 + **deterministic test embedder `EMBEDDER=test`** + fail-loud size; `remoteBindings:false`; `WORKERS_AI_API_TOKEN` (not `CLOUDFLARE_API_TOKEN`); `splitPassages` one-per-rule.
- `search_sales_policy` (3 nearest, signed-in company inside forTenant, cite document+line+similarity, threshold + `abstained`), `find_products`, admin `add_policy_document` (replace previous version, one txn, member+too-large error); read-only; RLS; no org/user input.
- `evals/retrieval.json` (12; 6/company; 5+1 off-topic; expected doc+line/abstain); `npm run embed`, `npm run eval:retrieval` (found-in-top-3 + abstention; CI test embedder); `scripts/`.
- two-company policies; lower discount limit for one; `AI` binding.

Blocked (no claim): **pgvector not available in local DB image** (`postgres:17-alpine`; `pgvector/pgvector:pg17` pull not completed; docker slow); **no Cloudflare Workers AI / no `WORKERS_AI_API_TOKEN` / no CF sign-in / no network model**; no `npm run embed`/`eval:retrieval` measured run; no `npm test` against pgvector; no Claude/ChatGPT; **no deploy (`ZodLazy`)**; no commit/push/tag/submit. `wrangler types` `write EOF` in sandbox (used `--include-runtime=false` + runtime types); **`npx tsc` green.**

## Core rest-later
Everything above is the official Core; screenshots `claude.png`/`chatgpt.png`, project defence, `step-08-done`, submit, real bge-m3 measured threshold tuning, hybrid-word check, `EXPLAIN` HNSW at size, cost estimate, CI, deployed Claude/ChatGPT = rest-later once pgvector + Workers AI + deploy are available.


## What I learned / hard / next
- **What I learned:** pgvector on Neon (same tables + RLS); `bge-m3` 1,024-dim via Workers AI `AI`; `splitPassages`; HNSW; tenant-scoped `forTenant`; cite document+line; **abstain below threshold**; retrieval question set in CI; admin `add_policy_document`.
- **What was hard / how I got past it:** pgvector not available in local `postgres:17-alpine` image + `pgvector/pgvector:pg17` pull failed; Workers AI can't run in sandbox; used `EMBEDDER=test` deterministic offline embedder for tests/CI; **not verified end-to-end; no fabricated results**.
- **What I'll learn next on my own:** real pgvector + Workers AI `@cf/baai/bge-m3` runtime; `npm run embed` + `npm run eval:retrieval` against live Neon+pgvector; CI workflow; measured threshold; `EXPLAIN` HNSW at size; hybrid word+meaning; live Claude/ChatGPT + defence; then step 9.

