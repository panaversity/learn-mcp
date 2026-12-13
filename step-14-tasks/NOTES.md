Live `/mcp` URL: **https://learn-mcp-step-14.learn-mcp-step-14.workers.dev/mcp** (deployed 2026-12-09)

# Step 14 — Tasks

## What is in this step

Step 14 keeps the tenant-scoped sales-report fallback tools (`start_sales_report`, `get_report_status`, `approve_report`) AND exposes the Step 13 `generate_sales_report` Workflow as standard MCP Tasks on top of the existing **`reports` table + Cloudflare Workflow**. No separate task store is added.

**MCP Tasks lifecycle (implemented + unit-tested; not yet verified against a live Tasks-capable client).** All task operations require protocol revision `2026-07-28` + the advertised `io.modelcontextprotocol/tasks` capability; every operation re-checks **verified company + user ownership + current D1 membership** on each request; identity is never taken from params; unknown id / invalid id / other company / other owner / removed member -> `Task not found.`; **terminal states (completed/failed/cancelled) never change**; JSON-RPC errors are returned (invalid params, method-not-found, missing-capability, internal).

- **Task creation from `tools/call`:** `generate_sales_report` (task-augmented tool) creates the Workflow instance + durable `reports` row and returns a **`CreateTaskResult`** (`resultType:"task"`, task id == Workflow instance id, `working`, `ttl`, `createdAt`, `lastUpdatedAt`, `pollInterval`, `statusMessage`; step-14 `ttlMs`/`pollIntervalMs` aliases also emitted). `start_sales_report` remains the non-task fallback. Server advertises `tasks:{list,cancel,requests.tools.call}` + `extensions[io.modelcontextprotocol/tasks]`.
- **`tasks/get`:** `working` | `input_required` | `completed` (+ `result`) | `failed` (+ `error`) | `cancelled`, mapped from Workflow status + `reports`. Result retrieval = `tasks/get`.`result` and `tasks/result`.
- **`tasks/update`:** answers `input_required`. The only pause is **`confirm-large-report`** (report covers **>1 year** of orders; `LARGE_REPORT_DAYS=365`). The Workflow waits on `CONFIRM_EVENT_TYPE` with `CONFIRM_TIMEOUT`; `tasks/update` accepts `inputResponses[confirm-large-report]` = `{action:'accept',content:{confirm:true}}`. **Same company + user** who started; membership re-checked in D1; **a user removed while the task waits in `input_required` is CANCELLED instead of continuing** (Workflow terminated, `reports.status='cancelled'`, confirm event not sent); the Workflow **re-checks membership again before any consequential work**. Decline/cancel/not-confirm/timeout -> cancelled. No task can be answered into a terminal state.
- **`tasks/cancel`:** cooperative cancellation; **terminates the Workflow**; marks `reports.status='cancelled'`; owned + member-checked; **idempotent on terminal**; acknowledgement only (completion may race).
- **`tasks/result`:** completed result payload; error if failed/cancelled/not-ready. **`tasks/list`:** caller's own tasks in this company.
- **TaskStatus widget:** `ui://task-status` (`widgets/TaskStatus.tsx`) shows working/input_required then result/error/cancelled; safe text rendering; tenant safety server-side. Built with `npm run build:widgets`.
- **States:** `queued/working -> input_required -> working -> (awaiting-approval) -> completed(published|refused|completed) | failed | cancelled`. Refused report = completed task with `isError`. (Step-13 admin approval remains a separate `approval` event / `approve_report`.)

**Persistence:** `reports` (RLS forced, `(org_id,report_id)`, `user_id`, `current_step`, `status`, `summary`, `refused_reason`, `created_at/updated_at`). Migration **`0011_task_states.sql`** widens `status` CHECK to include `cancelled`; `input_required` tracked in `current_step`. `input_required` has no separate input-response ledger; the confirm event is the single answer path. **Migration applied 2026-12-09 to the `step14` database.**

## SDK note

`@modelcontextprotocol/server` **2.4.0** ships `TaskSchema`/`CreateTaskResultSchema`/`CancelTaskResultSchema` wire types + `TaskStatusSchema` (incl. `input_required`) but **no modern Tasks runtime**, and does not list `tasks/update`. Operations are implemented as **explicit-schema custom methods** (`server.server.setRequestHandler(...)`); `tasks/update` is registered as a custom method. **Not claiming full Tasks support until verified against a live Tasks-capable server runtime + client.** Client support varies (see MCP client matrix); `start_sales_report` fallback covers clients without Tasks.

## Local verification and deployment

**Deployment (2026-12-09), Cloudflare account `b9df5faf18a45f2389b6236893a80388` (zaminalam20@gmail.com):**
- Worker `learn-mcp-step-14` → **https://learn-mcp-step-14.learn-mcp-step-14.workers.dev/mcp**; Workflow `learn-mcp-step-14-generate-sales-report` created.
- D1 `learn-mcp-step-14-auth` (`fafb206b-365c-46b7-9817-03a4ebb5edf7`); auth migrations `0001`-`0002` applied with `--remote`.
- KV `learn-mcp-step-14-settings` (`3dc5a0490fd948eb992dbc73b9f9f064`).
- Hyperdrive `learn-mcp-step-14` (`6b80d1ad5df74a5ba3132ea5c454e2c3`), caching **disabled**, pointing at database **`step14`** inside the **step-13 Neon branch** (the free plan's 10-branch limit was reached, so no new branch was possible) with connector role **`step14_connector`** (NOBYPASSRLS, member of `stockroom_connector`; a separate login keeps the existing steps' Hyperdrive credentials valid). Migrations `0001`-`0011` applied to `step14`; RLS verified (0 rows without tenant, only `org-demo` with it, no cross-tenant rows).
- Secrets `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` set with `wrangler secret put`.
- Live checks: `/mcp` → **401** (OAuth challenge), `/.well-known/oauth-protected-resource` → **200**, `/sign-in`, `/sign-up`, `/consent`, `/select-company` → **200**, `/` → 404.
- Fixed while deploying: DO migration now uses `new_sqlite_classes` (free plan), `GenerateSalesReport` is exported from `src/index.ts`, and the step-13 OAuth pages (`sign-in-page.ts`, `oauth-pages.ts`, `test/oauth-pages.node.test.ts`) were ported (47 tests pass). After Claude showed no figures while ChatGPT did, the sales tools now put their data in the text content too (Claude renders only text, not `structuredContent`), `start_sales_report` accepts an explicit `periodStart`/`periodEnd` (e.g. the last 30 days) besides `year`, and the report/task tool descriptions say so.

Typecheck (`wrangler types && tsc`) passed. Node tests: new `test/task-lifecycle.node.test.ts` (+15) and existing `workflow-task-operations` (7) pass; covers **success, invalid ids, cross-tenant, ownership, removal/authority, cancellation, terminal states, input_required, result retrieval, task creation shape, expiration/timeout (`CONFIRM_TIMEOUT`/`APPROVAL_TIMEOUT`)**. Step-14-only runs pass; full suite has **pre-existing** failures unrelated to this work: 14 DB-gated suites need real PostgreSQL (none here; `127.0.0.1:55432` refused; `role stockroom_owner already exists`) and 1 pre-existing `order-import-csv` count test. **`npm run build` passed** (widgets incl. `task-status` + Worker bundled). **Remaining: live client acceptance in Claude and ChatGPT, and the screenshots.**

## Reflection — complete in your own words

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
