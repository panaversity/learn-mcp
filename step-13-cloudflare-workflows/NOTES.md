Live MCP server: https://learn-mcp-step-13.aqma.workers.dev/mcp

# Step 13 notes: Durable jobs with Cloudflare Workflows

- Workflow: `learn-mcp-step-13-sales-report` (class `SalesReportWorkflow` in `src/reports/workflow.ts`), bound as `env.SALES_REPORTS` in this same Worker (`wrangler.jsonc`, `"workflows"`) and exported from `src/index.ts`. `wrangler deploy` registers it; nothing to create by hand.
- Params: `{ v, tenant: { orgId, userId, requestId }, reportId, from, to }`, checked with one Zod schema (`src/reports/params.ts`) by the tool that builds them and by the run that reads them. The tenant envelope comes from the verified token, never from input. The run's instance id is the `report_id`.
- `reports` table (Neon, migration 0014): forced row-level security like every business table; `stockroom_app` may select, insert and update, never delete. One report being built per user at a time (a partial unique index). The table, not the Workflow, is the source of truth: Cloudflare keeps a finished run's details for a few days only.
- Steps, each safe to repeat:
  1. `check-starter`: re-checks in D1 that the starter is still a member; otherwise the report is `refused` and nothing is read.
  2. `read-orders-page-N`: 500 orders per page by keyset (date, order number); Postgres adds the page up by month, product and customer, so the Worker uses little CPU. Records `pages_read`. At most 200 pages.
  3. `compute-totals`: a pure merge of the saved page totals, in whole cents (`src/reports/aggregate.ts`).
  4. `save-report`: re-checks membership, then `update ... where status = 'running'` to `awaiting_approval`.
  5. `wait-for-approval`: `step.waitForEvent("report-approved", 7 days)`; on timeout `expire-report` marks it `expired`.
  6. `publish-report`: right before writing, re-checks in D1 that the approver is from this company and still an admin, and the starter still a member; otherwise `refused` with a reason. Then `update ... where status = 'awaiting_approval'` to `published`.
  - Any step that still fails after 5 retries (10 s, 20 s, 40 s, 80 s, 160 s; 1 minute per try): `record-failure` marks the report `failed`, and the run ends as errored.
- Tools:
  - `start_sales_report` (any member; write rate limit): `year` or the last 12 full months; records the report, creates the run, answers at once with `report_id`.
  - `get_report_status` (read-only): stage, pages read, the run's own status, the recorded reason if it stopped, and a short summary once built. Members see their own reports, admins the whole company's; never another company's.
  - `approve_report` (admins only): sends the approval event with the approver's tenant envelope; approving a published report again does nothing.
- Tests: 211 pass against the step-13 dev branches. New: `test/reports/` (merge and params; period rules; the Workflow through the Vitest plugin's introspection: publish, retried page, failed step, timeout, a demoted approver, another company's approval, a starter removed before the run and after the build, repeat-safe save; the three tools through `/mcp`, including member and cross-company refusals). The tenant matrix and cross-tenant suite include `reports`.
- Resources (2026-12-03): D1 `learn-mcp-step-13-auth`, KV `learn-mcp-step-13-config`, queues `learn-mcp-step-13-order-imports` and `-dlq`, Neon branches `step-13` and `step-13-dev` in both projects, Hyperdrive `learn-mcp-step-13` and `learn-mcp-step-13-enterprise` (caching off). To stay within Cloudflare's 10 Hyperdrive configs, `learn-mcp-step-06` and `learn-mcp-step-07` were deleted; steps 06 and 07 can no longer reach their databases. The account is also at the free plan's 10 D1 databases.

## Before you test

This step has its own sign-in database, so sign up again in each client and pick or create a company. Then give that company the demo data:

```powershell
npx wrangler d1 execute learn-mcp-step-13-auth --remote --command "select id, name from organization"
```

```powershell
npm run db:seed:production -- <your company id>
```

## Test it

Connect `https://learn-mcp-step-13.aqma.workers.dev/mcp` in Claude and in ChatGPT, as an admin of your company, and start a fresh chat with only this connector on.

1. **Start a report:** "Build our annual sales report for the last 12 months." Expect `start_sales_report` to answer within seconds with a report ID, built in the background.
2. **Check on it:** "How is that sales report going?" Expect `get_report_status`. If it is still being built, wait 10 to 20 seconds and ask again, until it says it is waiting for approval, with total revenue, the best month and the top 3 products and customers.
3. **Approve it:** "Approve and publish that report." Expect `approve_report` to say the approval was sent.
4. **Confirm:** "Is the report published now?" Expect `get_report_status` to say published.
5. **A year:** "Build a sales report for 2025." Expect a period of 2025-01-01 to 2025-12-31.
6. **One at a time:** start a report and, straight away, "Start another one." Expect a refusal naming the report still being built.
7. **Members can't approve:** as a member (not an admin), "Approve report <id>." Expect a 403 refusal. As a member, `get_report_status` shows only your own reports.

## Where to watch the runs

In the Cloudflare dashboard: **Compute (Workers)** → **Workflows** → `learn-mcp-step-13-sales-report`.

- The list shows every run (instance) by its ID (the `report_id`) and status: Queued, Running, Waiting (sleeping, retrying or waiting for the approval event), Complete, Errored or Terminated.
- Open a run to see each step in order (`check-starter`, `read-orders-page-1`, ..., `wait-for-approval`, `publish-report`), how long each took, how many attempts it needed, its output and any error.
- Logs: **Workers & Pages** → `learn-mcp-step-13` → **Logs**. Look for `report_started`, `report_ready`, `report_approved`, `report_published`, `report_publish_refused`, `report_expired` and `report_failed`. They carry ids only, never sales data.

From the terminal:

```powershell
npx wrangler workflows instances list learn-mcp-step-13-sales-report
```

```powershell
npx wrangler workflows instances describe learn-mcp-step-13-sales-report latest
```

## Testing that a failed step is retried

- **In the tests (repeatable):** `test/reports/workflow.test.ts` uses the Vitest plugin's `mockStepError` to make `read-orders-page-1` fail twice: the run retries it and still publishes the right totals. With 6 failures (more than the 5 retries) the report ends `failed` with a reason and the run is errored. Run them with:

```powershell
npx vitest run test/reports/workflow.test.ts
```

- **On the live server:** open a run in the dashboard (or `instances describe`) and look at each step's attempt count. A step that needed more than one attempt was retried, and the steps before it weren't run again. A retried step never adds a second report or double-counts orders, because every step is safe to repeat.

## Reflection

### What I learned

I learned how to use Cloudflare Workflows to run multi-step MCP jobs that save their progress, survive crashes, and pause safely while waiting for a human's approval.

### What was hard, and how I got past it

Making sure every step could retry safely without duplicating data—and double-checking user permissions right before publishing—was tricky, so I designed idempotent steps and scoped every run to the signed-in tenant's database envelope.

### What I will learn next on my own

Next, I will explore Step 14 to see how the standard MCP Tasks extension builds on top of these background workflows.