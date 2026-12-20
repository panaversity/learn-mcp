https://learn-mcp-step-14.bashartc14.workers.dev/mcp

# Step 14: Long-Running Work with Tasks

## What this step added

- The MCP Tasks extension (`io.modelcontextprotocol/tasks`) on top of step 13's sales report Workflow. The server advertises it in its capabilities, and a tool can return a task handle instead of a final result.
- `generate_sales_report`: takes a period (`from`/`to`, months as YYYY-MM, at most 24 months), creates the `sales_reports` row and the Workflow run, and returns a task handle (`resultType: "task"`, `taskId` = the Workflow instance ID) when the client declared Tasks support. Without that declaration it returns the normal result with a run ID.
- `tasks/get`: maps the durable report row plus the Workflow instance to the task status - `working`, `input_required`, `completed` (with the report as the result), `failed` (with a reason) or `cancelled`. A task ID from another company looks exactly like a missing one.
- `tasks/update`: answers the size confirmation. It checks that the caller is the same company (row lookup under RLS) and the same user who started the task, and that the user is still a member, then sends the answer to the Workflow as an event.
- `tasks/cancel`: terminates the Workflow instance and records the cancellation. Only the starter or a company admin may cancel.
- Size confirmation: a report longer than a year moves to `input_required` with an elicitation form ("This report covers 18 months (2024-07 to 2025-12). Run it anyway?"). The Workflow waits with `step.waitForEvent`, re-checks the answer and the starter's membership, then continues, refuses or cancels.
- Progress: the Workflow records pages read and orders read after every page, and both `get_report_status` and `tasks/get` show them.
- `TaskStatus` widget: reads the task handle, polls `get_report_status` through the host, shows the status, current step, progress counters and, when published, the finished report.
- Table changes (migration `0013_report_progress.sql`): `period_start`, `period_end`, `pages_read`, `orders_read`, and the new statuses `awaiting_confirmation` and `cancelled`.
- `start_sales_report`, `get_report_status` and `approve_report` still work unchanged for clients without Tasks support (ChatGPT today).

## Notes and limits

- Reused step 13's D1 auth database, Neon branch, Hyperdrive configs, settings KV and `BETTER_AUTH_SECRET` by choice, so only `BETTER_AUTH_URL` differs. Applied migration 0013 to the shared and enterprise databases.
- New resources for this step: queues `learn-mcp-step-14-order-imports` and its DLQ, Workflow `learn-mcp-step-14-sales-report`, and the Worker's own `UserState` Durable Object namespace. Deployed as `learn-mcp-step-14`.
- `compatibilityDate` stays `2026-12-15`: the pinned `@cloudflare/vitest-plugin` bundles a `workerd` that rejects newer dates.
- The manager approval stays a separate admin action (`approve_report`), because the approver may not be the task's owner; the task shows the wait as `working` with a message.
- `@modelcontextprotocol/server` 2.4.0 has no first-class Tasks extension API, so the extension methods are registered as custom request handlers, and returning `resultType: "task"` from a tool is a documented cast.
- The SDK lifts `inputResponses` out of the params into the request context, which is where `tasks/update` reads them.
- ChatGPT does not render MCP Apps widgets, so text results are all it shows; check the client support matrix for Tasks there.

## Testing

- `npm run typecheck` passes; `npm test` passes 90 tests in 14 files, including 15 in `test/tasks.test.ts`: task handle returned with Tasks, normal result without it, `tasks/get` polling to `completed` with the published summary, a foreign company's task hidden from `tasks/get` and `tasks/cancel`, a >1-year report pausing and resuming through `tasks/update`, cancel terminating the Workflow run, and a removed user cancelling a waiting task.
- Deployed with `cf deploy` after creating the two queues; `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` were set as secrets at deploy time.
- Manual checks in Claude and ChatGPT: screenshots still to add in this folder as `claude.png` and `chatgpt.png`.

## Practice questions

Practice: (not answered yet - answer the 15 questions in this step's README first, then record your answers here)

## Reflection

- What I learned: Tasks is the protocol face for long work - one tool call can hand back a task handle, and the client tracks it with `tasks/get`, answers it with `tasks/update` and stops it with `tasks/cancel`, while the Workflow stays the durable engine that actually runs the job.
- What was hard and how I got past it: mapping the Workflow's states onto task states, because the row and the instance disagree while a job runs; I made the saved row the source of truth for the pause states and let the instance's terminal states win, and I found that the SDK lifts `inputResponses` out of the params into the request context.
- What I will learn next on my own: the Events extension (step 15), and how `notifications/tasks` could replace polling once `subscriptions/listen` is supported.
