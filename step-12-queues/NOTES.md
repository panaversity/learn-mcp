Live `/mcp` URL: **https://learn-mcp-step-12.faqehanoor022.workers.dev/mcp** (deployed 2026-12-07)

Verified unauthenticated: `GET /mcp` and `POST /mcp` → **401** with an OAuth `WWW-Authenticate` challenge; `/.well-known/oauth-protected-resource/mcp` → **200**; `/api/auth/ok` → **200**. Authenticated tool calls from Claude/ChatGPT are **not yet verified**; no screenshots yet.

Deployment record:
- Worker `learn-mcp-step-12`; D1 `learn-mcp-step-12-auth` (`f5a56329-b858-496e-bae0-59eaa1bc78cb`); auth migrations `0001`–`0002` applied remotely. **D1 total for the account: 9/10.**
- Hyperdrive `2f3244d8389349da928e17186809dab2`, caching **disabled**, connector role `stockroom_connector`. KV `learn-mcp-step-12-settings` (`ed728024f63b432c99f2635a85890e40`).
- Queues created: `learn-mcp-step-12-order-imports` (+ dead-letter `learn-mcp-step-12-order-imports-dlq`); consumer `max_batch_size` 10, `max_retries` 5; DLQ consumer `max_retries` 3. Deployed bindings confirm Producer + Consumer.
- Neon: project `cold-bonus-45797050`, branch **`step-12`** (`ep-blue-mud-bd528ebg`), database `neondb`; migrations `0001`–`0010` applied incl. `0010_order_imports`. Project branch count: **9** (see `neonctl branches list`).
- Secrets: `BETTER_AUTH_SECRET` (48 random chars), `BETTER_AUTH_URL`.
- Fix applied during deploy: `"migrations": [ { "tag": "step-12-v1", "new_sqlite_classes": [ "UserState" ] } ]` (free plan rejects `new_classes`, error 10097) and `"alias": { "zod/v4": "zod" }` (`ZodLazy`, code 10021).

# Step 12 — Queues

## What is in this step

This implementation adds queued order-import processing, durable import state, validation for CSV rows, and a dead-letter path for failed work. Queue messages carry the authenticated company and user context; the consumer re-checks membership before writing tenant-scoped data. The step carries forward the earlier auth, sales, widget and retrieval code.

## Local verification and deployment

Verified 2026-12-09 against a disposable local `pgvector/pgvector:pg17` PostgreSQL:

- `npm run test:node`: **23 files, 185 tests passed, 0 failed, 0 skipped** (order-import queue handler, consumer tenant re-check, CSV parsing, message validation, store, order writer, RLS and tenancy suites included).
- `npm run typecheck` and `npm run build`: pass.
- `npx wrangler deploy`: succeeded with the queue Producer + Consumer bindings (version `18117194-e90d-47bb-9217-2121c03e5468`).

The deployed Worker is live (see the URL above). Authenticated client calls and screenshots are still pending.

## Fixes after the audit (2026-12-09)

- **Browser OAuth pages were missing:** `/sign-in`, `/sign-up`, `/select-company` and `/consent` returned 404 on the live server because they were forwarded to Better Auth's API handler. The Step 10 page modules were ported in, routed before the auth handler, with the OAuth client name read from D1 for the consent page. The sign-up page posts to the literal `/api/auth/sign-up/email` (no browser reference to the server-only `AUTH_BASE`). 16 page tests added.
- **Test harness:** `test/setup-postgres.mjs` now has the admin pre-create the `vector` extension (it is not a trusted extension, so the non-superuser owner cannot); the Node vitest config aliases `cloudflare:workers` to a small stub so pure helpers beside the `UserState` Durable Object can be tested without the Workers runtime.

## Reflection

- **What I learned:** background work with Cloudflare Queues: the producer only enqueues a message, the consumer does the writing, and at-least-once delivery means every write must be idempotent. Each message carries the tenant envelope (company, user, request id), the consumer re-checks membership before touching data, and failures retry into a dead-letter queue instead of being lost.
- **What was hard / how I got past it:** the queue tests needed a real Postgres with pgvector, and the worker-only `cloudflare:workers` module broke the Node test pool; I pre-created the extension as admin and stubbed that module in the Node config, then verified all 185 tests.
- **What I will learn next on my own:** how Queues behave under retries and load in the live Worker, then durable jobs with Cloudflare Workflows in Step 13.
