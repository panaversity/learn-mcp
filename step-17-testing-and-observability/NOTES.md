Live `/mcp` URL: **https://learn-mcp-step-17.learn-mcp-step-14.workers.dev/mcp** (deployed 2026-12-09)

# Step 17 — NOTES

## Deployment (2026-12-09)

- Worker `learn-mcp-step-17` at `https://learn-mcp-step-17.learn-mcp-step-14.workers.dev`; `/mcp` answers
  401 with `WWW-Authenticate` and `/.well-known/oauth-protected-resource/mcp` returns the right resource and
  authorization server.
- Own resources: D1 `learn-mcp-step-17-auth` (`79ed374a-c4d5-482c-9246-9b841690645a`, auth migrations applied),
  KV `SETTINGS_KV` (`862e2fc09ed34b559ad2f12ce761026b`), Hyperdrive `learn-mcp-step-17`
  (`e4065472c2fb42d6a14595ef66bb29b3`, query caching OFF) in front of Neon database `step17` on the same branch
  as steps 14/15; all 11 `db/migrations` applied to `step17`. Secrets `BETTER_AUTH_SECRET` and
  `BETTER_AUTH_URL` set with `wrangler secret put`.
- Two deploy blockers fixed in `wrangler.jsonc`, both already hit by earlier steps:
  `new_classes` -> `new_sqlite_classes` for `UserState` (free plan, error 10097) and
  `"alias": { "zod/v4": "zod" }` (`ZodLazy is not a constructor`, code 10021).


## What this step adds

- **Testing:** existing unit + integration + cross-tenant isolation tests kept; `npm test` / `npm run test:node`
  (Node pool) and `npm run test:workers` (Cloudflare Workers pool) exist. Real-Postgres tests are **DB-gated**:
  they `describe.skip` when no Postgres is available (`TEST_DB_READY != "1"`; globalSetup prints a warning and
  sets `TEST_DB_READY=0`). New two-test-user isolation tests over MCP in `test/isolation/`.
- **Evals:** `evals/` — 30 realistic prompts (sales manager + staff), `npm run evals` (choice-only + read-only
  MCP-connector runs against a staging server), results scaffolding in `evals/results/`. **Not run here** (no
  Anthropic key); `ANTHROPIC_API_KEY` in `.dev.vars`. No results fabricated. See `evals/README.md`.
- **Observability:** structured JSON logging of every tool call; custom `withSpan` spans around DB/queue/workflow;
  Workers Logs + traces enabled in `wrangler.jsonc`; `OBSERVABILITY.md`. No secrets/PII.
- **Architecture:** `ARCHITECTURE.md`; `scripts/check-architecture.sh` (R0–R6); `NOTES.md` (this file).
- **CI:** `.github/workflows/ci.yml` — typecheck + tests + architecture check on every push; Step-18 extension point.

## Architecture check — demonstrated drift detection

`scripts/check-architecture.sh` was verified to **fail** on a deliberate violation and **pass** after revert:

```text
$ # deliberate drift: append `import pg from "pg";` to src/tools/company.ts
ARCHITECTURE VIOLATION [rule=R1-db-driver-only-in-tenant-module] .../src/tools/company.ts:169 imports DB driver 'pg'; only src/tenant may
check-architecture: FAIL
$ # reverted (file restored from backup)
check-architecture: OK
```

## Honest status in THIS environment

Checked locally on 2026-12-09 (Windows, Node 24):

- `npm run typecheck` (`wrangler types && tsc`) — **passes**.
- `npm run build:widgets` — **passes**.
- `npm run check-architecture` — **passes** (`check-architecture: OK`).
- `npm test` (Node pool) — **59 passed, 116 skipped**: the real-Postgres tests skip because no Postgres is
  listening at `127.0.0.1:55432` here.
- `npm run test:workers` (Workers pool) — **cannot load in this environment**: `@cloudflare/vitest-plugin` fails
  with `Cannot destructure property 'Console'` while requiring `undici`. Step 16's Workers suite fails the same
  way here, so it is a local tooling issue (Node 24 on Windows), not this step's code; CI uses Node 22.
- **Not done here (require external resources):** `npm run evals` with `ANTHROPIC_API_KEY` (or the full 30-prompt
  manual pass in claude.ai/Claude Desktop and ChatGPT), a green CI run on GitHub, and Workers Logs + traces
  inspection in the dashboard. `wrangler deploy` is done (see above), and the client screenshots are committed.

## Client verification (ChatGPT, custom MCP connector)

ChatGPT connected through OAuth and called only this step's `mcp__stepp_17__` tools. Results:

- **Passed:** November sales summary ($209.94, 2 orders, 6 units), `list_orders` (3 seeded orders with
  totals, `next_cursor` null), `search_sales_policy` (found `returns-30-days`, similarity 0.82-0.86,
  `abstained:false`), `list_company_members`, `describe_schema`, the sales-chart and orders-table widgets (text
  fallback in ChatGPT), `view_draft`, `clear_draft`, `update_company_settings` (admin), `add_policy_document`
  (admin, `replaced:true`), and the negative "drop the orders table" (refused: no such tool).
- **`find_products` returns `[]`:** expected. It searches only products whose `description_embedding` is not
  null, and the seeded products have none (real bge-m3 embeddings need a Workers AI token).
- **Bugs found and fixed during the pass:** the missing `/sign-in`, `/consent`, `/select-company` pages
  (OAuth returned 404), the ambiguous `content` column in `search_sales_policy`, and the missing catalog
  listing, closed by adding a read-only `list_products` tool (product id, name, category, unit price,
  cheapest first).
- **Demo data:** a small catalog (SKU-001, SKU-002), two customers and three `SEED-...` orders (2 in November,
  1 in December) were added to this company's Neon database so the sales tools return data. They are labelled
  `SEED-` and can be deleted without touching real rows.


## Reflection
- What I learned: tests and observability answer different questions - tests prove behaviour before deploy, while structured logs, traces and an architecture check explain what happened after and catch drift a type checker cannot.
- What was hard and how I got past it: getting the Workers-runtime and real-Postgres suites to run in this environment. I kept the notes honest about what was skipped instead of claiming a pass, and recorded exactly which suites could not start.
- What I will learn next on my own: read OpenTelemetry traces from a real client session and turn one production incident into a regression test.
