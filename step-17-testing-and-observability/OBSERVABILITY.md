# OBSERVABILITY.md: where to look when something breaks

Step 17. Server: `learn-mcp-step-17` (one Cloudflare Worker that serves `/mcp`, the sign-in pages, a queue consumer, a Workflow, two Durable Object classes and a cron). This page says what the server records, where to find it, and which place to check first for each kind of problem.

## What the server records

| Signal | Where it comes from | What it holds | What it never holds |
| --- | --- | --- | --- |
| **Tool-call log**: one line per tool call, `event: "audit"` | `withErrorHandling` in `src/tools/errors.ts`, written by `src/security/audit.ts` | `tool`, `org_id`, `user_id`, `request_id`, `outcome` (ok, error, confirmation_needed, task, failed, rate_limited, forbidden, unauthenticated), `duration_ms`, and `error_type` when the call didn't succeed (a Postgres SQLSTATE such as `42501`, an error class, or the outcome) | arguments, results, names, emails, tokens, SQL, error messages |
| **Refusals**: the same `audit` line for a request turned away before any tool ran | `src/index.ts` | `outcome: unauthenticated` (bad or missing token) or `forbidden` (no membership, missing scope) | the token itself |
| **Failure details**: `tool_error`, `events_enqueue_failed`, `events_sweep_failed`, `report_approval_failed`, `draft_not_cleared` and others | each `console.error(JSON.stringify(...))` in `src/` | the ids above plus a `code` | the same: ids and codes only (`src/security/redact.ts`) |
| **Invocation logs** | Cloudflare, for every request, queue batch, cron run and Workflow step | URL, status, CPU and wall time, outcome | the request body |
| **Traces** | Cloudflare (fetch, KV, D1, Durable Objects, queue sends, handlers) plus our custom spans (`src/observability/spans.ts`) | one tree per request: `tool <name>` › `db.transaction` (with `db.read_only` and `stockroom.org_id`), `queue.send imports` / `queue.send events` (with the batch size), `workflow.create sales-report`, `workflow.sendEvent approval` / `confirm`, `workflow.terminate` | the same rule: span attributes are ids, counts and fixed words |
| **Metrics** | Cloudflare | requests, errors, CPU time, wall time, subrequests, per Worker and per version | |

Logs and traces are switched on in `wrangler.jsonc` (`observability.logs` and `observability.traces`, sampling rate 1, so every request). On the Free plan logs and traces share 0.5 GB of ingestion a day and are kept for 7 days. For a busy client, lower `head_sampling_rate`; the `audit` lines are the record of who did what, so for a real client also send them on with Logpush to storage the client owns and keep them as long as their contract says (SECURITY.md).

## Where to find each one

All in the Cloudflare dashboard, **Workers & Pages › learn-mcp-step-17**, unless it says otherwise.

- **Logs:** the **Observability** tab (or **Logs**). Useful queries, in the query builder:
  - every tool call by one user: `event = "audit"` and `user_id = "<id>"`
  - what failed in the last hour: `event = "audit"` and `outcome = "failed"`, grouped by `tool` and `error_type`
  - slow tools: `event = "audit"`, then p95 of `duration_ms` grouped by `tool`
  - one request end to end: `request_id = "<id>"` (the id is in every line for that request, including background work started by it)
- **Live tail while you reproduce a bug:** `npx wrangler tail learn-mcp-step-17 --format json` (Ctrl+C to stop). Add `--search "\"outcome\":\"failed\""` to see only failures.
- **Traces:** the **Observability › Traces** view. Open a trace for a `POST /mcp` request, and look for the `tool <name>` span and what it spent its time on underneath. A slow `db.transaction` points at Neon or Hyperdrive; a slow `queue.send` or `workflow.*` at that service.
- **Metrics:** the Worker's **Metrics** tab: requests, errors (by status), CPU and wall time, and the same per deployed version (useful right after a deploy).
- **Queues:** **Storage & Databases › Queues › learn-mcp-step-17-order-imports** (and `-dlq`, `-events`): backlog, messages retried, messages sent to the dead-letter queue.
- **Workflows:** **Workers & Pages › Workflows › learn-mcp-step-17-sales-report**: each run (its id is the report id), its steps, retries, and the error of a failed step.
- **Durable Objects:** the Worker's **Durable Objects** tab: requests and storage per class (`UserState`, `CompanyEvents`).
- **Hyperdrive:** **Storage & Databases › Hyperdrive › learn-mcp-shared**: queries, latency, connection errors.
- **Neon:** the Neon console, project **learn-mcp**, branch **Production**: **Monitoring** (connections, CPU) and the query log.

## When something breaks: check this first

| What the user or client sees | Look first at | What it usually means |
| --- | --- | --- |
| "Connection expired" or the client asks to sign in again | `audit` lines with `outcome = "unauthenticated"`, then the sign-in pages' invocation logs (status 4xx on `/api/auth/...`) | The token expired or was for another step (wrong audience); in ChatGPT, a sign-in page error. Step 16 fixed the 304 in `src/auth/client-metadata-fetch.ts`. |
| "Forbidden" or a tool missing for one user | `audit` with `outcome = "forbidden"` for that `user_id` | They were removed from the company, demoted, or connected without `stockroom:admin`. |
| A tool says "the sales database had a temporary problem" | `audit` with `outcome = "failed"`: its `error_type`; then the trace's `db.transaction` span; then Hyperdrive and Neon | `57P01`/`08006`: Neon restarting or asleep, retry. `42501`: a permission (row-level security or the role), a bug, not a retry. `53300`: too many connections. |
| A tool is slow | `duration_ms` p95 by tool, then a trace of a slow call | Most time in `db.transaction`: a query (check the plan with `npm run db:explain`). Time before the tool span: sign-in and tenant lookup (D1). |
| "Rate limit reached" | `audit` with `outcome = "rate_limited"` | The user passed 20 writes a minute (`UserState`). Expected behaviour, unless a loop in the model caused it. |
| A bulk import stays "running" | Queues backlog and DLQ for `learn-mcp-step-17-order-imports`, then `get_import_status` | A consumer failing and retrying (see its invocation logs), or rows moved to the dead-letter queue. |
| A sales report never finishes, or stays "awaiting approval" | The Workflow run with the report id | A failing step (its error is shown), or nobody approved it: it expires after its wait. |
| Webhook subscribers stop getting events | `events_enqueue_failed` and `events_sweep_failed` lines, then the `-events` queue | The send after commit failed: the cron sweep (every 5 minutes) re-queues it. A receiver failing 5 times in a row is suspended. |
| The model stopped choosing a tool, with no errors anywhere | Not in the logs: run `npm run evals` and compare with the last results in `evals/results/` | A changed description. The contract test's snapshot shows which one. |

## What none of this catches

- **Wrong answers that look right**, such as a total that is off: the tests (`npm test`) and the cross-tenant suite catch those, not the logs.
- **The model's reasoning in the client**: Claude and ChatGPT don't send it to us. The eval set is how to check behaviour.
- **Anything past 7 days**, or anything sampled out if you lower the sampling rate.
