# Changelog

All notable changes to this project are documented here. Format follows Keep a Changelog; versioning is semver (see `RELEASE-CHECKLIST.md`).

## [Unreleased]

- Step 19 deployed as `learn-mcp-step-19` (dev environment) with its own D1, KV, Hyperdrive/Neon database `step19`, queues and Workflow. Live `/mcp`: https://learn-mcp-step-19.learn-mcp-step-14.workers.dev/mcp
- React widget library with a shared runtime, host theming, and widget HTML bundled into the Worker (`src/widget-html.generated.ts`); fixed the orders-table and sales-chart result extraction.
- `new_sqlite_classes` for `UserState` (free plan) and the `zod/v4` alias, matching steps 11-17.
- Step 19: three-environment `wrangler.jsonc` (dev / `env.staging` / `env.production`), `deploy:staging` / `deploy:production`, CI/CD workflow, `RELEASE-CHECKLIST.md`, `CROSS-CLIENT-TEST-PLAN.md`, `SECRETS.md`, `NOTES.md`, `ARCHITECTURE.md`, `scripts/check-architecture.sh`, step-17-style `scripts/evals.mjs` + `evals/`.
- Bound Durable Object `UserState`, Queues (order-import + Step-15 events, each + DLQ), Workflow `GenerateSalesReport` per environment. No secrets committed.
- Fixed: connector lacked USAGE on the `events_outbox`/`events` sequences, so `create_order` failed when writing its outbox event (`0012_grant_event_sequences.sql`).
- Test harness is idempotent on a shared Postgres, pre-creates the `vector` extension, and derives role URLs from `TEST_ADMIN_DATABASE_URL`; DB-backed suites skip cleanly when no database is reachable.
- CI uses a pgvector-enabled Postgres service; dashboard eval expectations now match the intent catalog and are enforced by a test.
- OAuth browser pages (`/sign-in`, `/sign-up`, `/consent`, `/select-company`) are served by the Worker, fixing ChatGPT's 404 during connector sign-in.
- `scripts/seed-demo-data.mjs` (`npm run seed:demo`): idempotent, tenant-scoped demo orders for the current and previous two months.

## [0.0.0]

- Initial scaffold (Step-15 copy renamed `learn-mcp-step-19`).
