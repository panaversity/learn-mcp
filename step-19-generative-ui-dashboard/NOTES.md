# Step 19 implementation notes

Live MCP URL: **https://learn-mcp-step-19.learn-mcp-step-14.workers.dev/mcp** (deployed 2026-12-10, Cloudflare account zaminalam20@gmail.com)

## Built

- Ten intent routes in `src/dashboard-intents.ts`, connecting existing tenant-scoped tools, the shared monthly-sales-review skill, and five composable widgets: KPI card, table, chart, form, and report.
- `widgets/` is a small React library on one shared runtime (`widgets/shared.tsx`): tool-result extraction, sales-group normalization, host theming, and a single `mountWidget` helper per page. Untrusted text is rendered through React, never as raw HTML.
- `scripts/build-widgets.mjs` builds each widget into a self-contained HTML bundle and also emits `src/widget-html.generated.ts`, so the deployed Worker serves the `ui://` resources from its own bundle (Workers have no project filesystem at runtime).
- Registered the KPI and report MCP App resources and made all five widget bundles HTML entrypoints for the `ui://` resource loader.
- Expanded the monthly-sales-review skill with the ten intent patterns, tool choices, composition guidance, and tenant safety rules.
- Added `evals/dashboard-intents.json` with 20 prompt expectations (two for each intent) and a focused test that checks count and catalog references. The expectations are targets only; no Claude or ChatGPT results are claimed.

## Deployment (dev environment)

One Worker, `learn-mcp-step-19`, on the account's workers.dev subdomain, with its own resources:

- D1 `learn-mcp-step-19-auth` (auth migrations applied remotely)
- KV `learn-mcp-step-19-settings`
- Hyperdrive `learn-mcp-step-19` in front of Neon database `step19` (query caching disabled), reached with the least-privilege `step19_connector` role (no BYPASSRLS)
- Queues `learn-mcp-step-19-order-imports` (+dlq) and `learn-mcp-step-19-events` (+dlq)
- Workflow `learn-mcp-step-19-generate-sales-report`
- `BETTER_AUTH_SECRET` set with `wrangler secret put`

The `env.staging` and `env.production` blocks in `wrangler.jsonc` still hold placeholders: only the dev environment is deployed.

## Verification

- `npm run typecheck`: **PASS (exit 0)** (`wrangler types` + `tsc`).
- `npx vitest run --config vitest.node.config.ts test/dashboard-intents.node.test.ts`: **PASS**, 1 file / 3 tests.
- `npm run architecture` (`scripts/check-architecture.sh`): **PASS**.
- `npm run build:widgets`: **PASS**, five widget bundles plus `src/widget-html.generated.ts`.
- `wrangler deploy`: **PASS** → https://learn-mcp-step-19.learn-mcp-step-14.workers.dev
- Live checks: `/mcp` answers 401 with a `resource_metadata` challenge; `/.well-known/oauth-protected-resource` and the authorization-server metadata return 200; `/api/auth/ok` returns `{"ok":true}`.
- Database path checked with the connector role against Neon: connected as `step19_connector` (`bypassrls=false`); with no tenant set 0 order rows are visible (RLS fails closed); `org-demo` sees its seeded order; `org-other` sees none of it.
- The rest of the node suite needs a local Postgres (Docker), which is not running here: those files report their tests as skipped. `npm run test:workers` fails in this Windows environment inside `@cloudflare/vitest-plugin` (undici/bufferutil module loading), before any step-19 test runs.

### Final pass (2026-12-10)

Re-run with a local `pgvector/pgvector:pg17` Postgres:

- `npm run test:node`: **PASS, 23 files / 174 tests** against real pgvector (including the cross-tenant suite and the MCP integration tests).
- Without a reachable Postgres the DB-backed suites now **skip cleanly** (10 files / 58 tests pass) instead of failing at import: they share `test/db-vitest.ts` (`describe.skipIf`).
- `npm run typecheck`, `npm run architecture`, `npm run build:widgets` and `npm run build`: **PASS**.

Fixes made in this pass:

- **`0012_grant_event_sequences.sql`:** the connector role could insert into `events_outbox`/`events` but had no USAGE on their `bigserial` sequences, so `create_order` (which writes the outbox event in the same transaction) failed with `permission denied for sequence events_outbox_seq_seq`. A new migration grants them; run `npm run db:migrate` on each tenant database before deploying.
- **Test harness (`test/setup-postgres.mjs`):** role creation is idempotent on a shared local cluster, the `vector` extension is pre-created by the admin (only a superuser may), and role URLs derive from `TEST_ADMIN_DATABASE_URL` instead of the hard-coded port.
- **CI (`.github/workflows/ci.yml`):** the Postgres service is now `pgvector/pgvector:pg17`, so the DB-backed suites actually run.
- **Eval consistency:** `evals/dashboard-intents.json` expected widgets now match `src/dashboard-intents.ts` (regenerated from `evals/generate-dashboard-evals.mjs`), and the dashboard test fails if they ever drift.

Redeployed 2026-12-10 after applying `0012` to Neon (Worker version `3bf1e0c9-f5e5-4f83-8c91-37e183e168ac`): `/mcp` answers 401 with the `resource_metadata` challenge, `/.well-known/oauth-protected-resource/mcp` returns 200, and `/api/auth/ok` returns `{"ok":true}`.

### OAuth sign-in pages (2026-12-10)

ChatGPT's connector sign-in landed on `/sign-in` and got a **404**: the route was forwarded to Better Auth's API handler, which serves no HTML page. Ported step 08's browser pages (`src/auth/sign-in-page.ts`, `src/auth/oauth-pages.ts`) and served `/sign-in`, `/sign-up`, `/select-company` and `/consent` as HTML before the auth handler; the consent page reads the client name from D1 (`oauthClient`), never from the request. `test/oauth-pages.node.test.ts` adds 16 rendering tests (escaping, CSP nonce, no inline handlers, no web storage).

Verified live after redeploy (version `122b1a53-c8e3-4047-a09e-265fda1e05d1`): `/sign-in`, `/sign-up`, `/select-company` and `/consent` return 200 `text/html`, while `/mcp` still answers 401 without a token.

### Demo sales data (2026-12-10)

The signed-in company had no sales rows at all (the migration seed only belongs to `org-demo`, and its orders are dated January 2026), so "this month's revenue trend" correctly returned zeros. Added `scripts/seed-demo-data.mjs` (`npm run seed:demo` with `DATABASE_URL` and `ORG_ID`): idempotent demo categories, customers, products and orders for the current month and the two before it, written in one transaction with `app.tenant_id` set, so forced RLS still applies. Seeded the deployed company (`6pgcPWp3KQtjqC4QW8DM6K3jDeJ4b1Gg`): December 2026 now has 4 orders / 20 units / 1,537.18 revenue, with October and November at 2,541.24 each.

Live Claude/ChatGPT checks, screenshots, and the client defence are still pending; they are not represented as completed. The evaluation file records expected routes only; no model or client results are claimed.

## Retrospective

The intent map works best for questions with a clear fixed tool and data shape; composition lets a review combine totals, trends and supporting records without a fixed navigation tree. A fixed interface remains better for repeated operational work that needs stable controls and predictable scanning. Learner reflection in their own words remains to be completed after trying the flow in both clients.

## Client screenshots

Captured in this folder: `claude.png`, `claude1.png`, `claude2.png`, `claude3.png`, `chatgpt.png`, `chatgpt1.png` to `chatgpt6.png` (the dashboard widgets rendering in Claude and ChatGPT).

## Practice questions

Practice: 1 C, 2 D, 3 A, 4 D, 5 C, 6 B, 7 A, 8 B, 9 D, 10 A (answered with AI help)

## Reflection (draft with AI help; edit to your own words)

- **What I learned:** how an intent-driven dashboard works: a small library of well-described MCP App widgets that the model chooses and fills from tenant-scoped tool results, never from navigation.
- **What was hard and how I got past it:** making widget HTML available on Workers (there is no filesystem at runtime), so the widget bundles are generated into the Worker at build time; and keeping every screen inside the caller's company, which the tenant router and forced RLS handle on the server, not in the widget.
- **What I will learn next on my own:** measuring which prompts pick which widget in each client, and when a fixed UI is still the better answer.

