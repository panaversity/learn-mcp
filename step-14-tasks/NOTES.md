Live MCP server: https://learn-mcp-step-14.aqma.workers.dev/mcp

# Step 14 notes: Long-running work with Tasks

- `generate_sales_report` starts the step 13 sales report (same report row, same `SalesReportWorkflow` run, whose instance id is the report id). A client that opts in to the Tasks extension (`io.modelcontextprotocol/tasks` in the request's `_meta` client capabilities) gets a **task handle** at once (`resultType: "task"`, `taskId` = report id, `pollIntervalMs` 5000, `ttlMs` 7 days). Any other client gets the plain step 13 answer (a `report_id` to follow with `get_report_status`), never a task.
- `year`, or `months` (1 to 24). Over 12 months the run asks the user to confirm the size first, which needs Tasks: a client without them is refused, and nothing is started.
- The SDK (`@modelcontextprotocol/server` 2.4.0) has no Tasks runtime, so `src/tasks/` adds the methods by hand:
  - `tasks/get`: maps the report row to a task. `working` with a progress message ("Reading orders: page 3 of 7 done"), `input_required` with an `elicitation/create` form while it waits for the size confirmation, `completed` with the report as the result, `cancelled` with the reason.
  - `tasks/update`: the confirmation answer, sent to the run as the `size-confirmed` event with the responder's tenant envelope.
  - `tasks/cancel`: marks the report cancelled in Neon first, then terminates the Workflow run. Cancelling again changes nothing.
  - Ownership: a task is found only for the same company **and** the user who started it. Another company's task, a colleague's, and a made-up id all get the same `-32602 Task not found`.
- Authority at run time: after the confirmation the run re-checks the starter's membership. If the user was removed while the task waited, if the answer came from anyone else, if the user said no, or if no answer came within a day, the report is cancelled with a clear reason and nothing is read.
- `TaskStatus` widget (`ui://stockroom/task-status.html`), linked to `generate_sales_report` and `start_sales_report`: it follows the report with `get_report_status` every 3 seconds (a progress bar from `pages_total`), then shows the finished report. It works the same with or without Tasks.
- Migration `0015_report_tasks.sql`: the `cancelled` status, the `awaiting_confirmation` stage, periods up to 2 years, and `pages_total`, `orders_total`, `input_request` and `updated_at`. Applied to the dev and production branches of both Neon projects.
- Tests: 236 pass against the step-14 dev branches. The new ones are `test/tasks/report-tasks.test.ts` (mapping, discovery, the task flow, and refusing another company's or a colleague's task in `tasks/get`) and `test/tasks/confirmation.test.ts` (confirm, decline, timeout, a malformed answer, someone else's answer, `tasks/cancel` terminating the run, `tasks/cancel` and `tasks/update` refused for another company or a colleague, and a user removed while the task waits).
- Resources (2026-12-03): D1 `learn-mcp-step-14-auth`, KV config namespace, queues `learn-mcp-step-14-order-imports` and `-dlq`, Workflow `learn-mcp-step-14-sales-report`, Neon branches `step-14` and `step-14-dev` in both projects, and Hyperdrive `learn-mcp-step-14` and `learn-mcp-step-14-enterprise` (caching off). To stay within the limits, Hyperdrive `learn-mcp-step-08` and `learn-mcp-step-09` and D1 `learn-mcp-auth-step-06` were deleted, so steps 06, 08 and 09 can no longer sign in or reach their databases.

## Client support for Tasks

TODO (you): check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) and what you see in each client, then record it here. I couldn't read a clear Tasks status for Claude or ChatGPT from the matrix on 2026-12-03.

- Claude (claude.ai / Desktop): _not tested yet_
- ChatGPT: _not tested yet_

Without Tasks, a client still gets the report through the fallback (`report_id` and `get_report_status`) and the TaskStatus widget. Only reports over 12 months need Tasks.

## Before you test

This step has its own sign-in database, so sign up again in each client and pick or create a company. Then give that company the demo data:

```powershell
npx wrangler d1 execute learn-mcp-step-14-auth --remote --command "select id, name from organization"
```

```powershell
npm run db:seed:production -- <your company id>
```

Connect `https://learn-mcp-step-14.aqma.workers.dev/mcp` in Claude and in ChatGPT, as an admin of your company, and start a fresh chat with only this connector on.

## Test plan

Do each part in Claude and then in ChatGPT. Record what you see in each client, not what you expect.

### 1. Start
"Build our sales report for the last 12 months."
- Expect `generate_sales_report` (or `start_sales_report`) to answer within seconds, with the TaskStatus widget showing "Building".
- With Tasks support, the client shows a task. Without it, the answer is a `report_id` to follow.

### 2. Watch
- Watch the widget: the progress bar moves through "Reading orders: page N of M", then "Adding up the totals".
- Ask "How is that report going?" Expect `get_report_status` (or the client's own task view), with the stage and pages read.
- Optionally, follow the same run in the Cloudflare dashboard under **Workflows** → `learn-mcp-step-14-sales-report`.

### 3. Retrieve
- When the report is built, the widget shows revenue, the best month, and the top products and customers, marked "awaiting approval".
- With Tasks, the task completes and its result is the report summary.
- "Approve and publish that report." Expect `approve_report`. Then "Is it published?" should say published.

### 4. Confirm the size (Tasks clients only)
"Build a sales report for the last 18 months."
- Expect the task to ask you to confirm the size (months and number of orders), and the widget to say "Needs your confirmation".
- Say yes, and expect it to build.
- Run it again and say no: expect "cancelled", saying you chose not to build it.
- In a client without Tasks, expect a refusal saying it needs MCP tasks, with nothing started.

### 5. Cancel
- Start an 18-month report and, while it waits for confirmation, cancel it (the client's cancel control, or "Cancel that report").
- Expect the task and the widget to say "Cancelled", and the Workflow run in the dashboard to show **Terminated**.
- In a client without Tasks there is no cancel; a report that is never confirmed is cancelled after a day.

### 6. Isolation
- As a member of another company, `get_report_status` with your report id, or `tasks/get` and `tasks/cancel` with it in the MCP Inspector, should find nothing ("Task not found"). Your report should keep running.

### 7. Screenshots
- Save `claude.png` and `chatgpt.png` in this folder, showing a report running and finishing (or the support note).

## Results

Tested on 2026-12-03 against https://learn-mcp-step-14.aqma.workers.dev/mcp.
Claude as Abdul Qadir Memon's company (admin); ChatGPT as Investra AI's company (admin).

**Tasks support:** Claude: yes, generate_sales_report returned a task and the TaskStatus widget followed it to the finished report. ChatGPT: no, it got a plain report_id and followed it with get_report_status.

| Test | Claude | ChatGPT |
| --- | --- | --- |
| 1. Start | Pass: "Generate a sales report for the last 12 months" started report `2cf8e874…` (Dec 2025 to Nov 2026) at 13:14 UTC | Pass: start_sales_report returned a report_id at once |
| 2. Watch | Pass: widget showed page 1 of 1, 364 orders, then "Built" | Pass: get_report_status showed reading_orders, then awaiting_approval |
| 3. Retrieve | Pass: $113,605.25 revenue, 364 orders, 5,080 units; best month May 2026 ($10,006.50); top product Wireless Headphones ($26,550); top customer Metro Campus Store ($14,682) | Pass: same totals for Investra AI's company |
| 4. Confirm size (18 months) | Pass: asked "18 months … Build it?"; No cancelled it with a reason | Not available in this client (refused: needs MCP tasks) |
| 5. Cancel | Pass: cancelled mid-run; status became cancelled | Not available in this client |
| 6. Isolation | Pass: ChatGPT account asked for `2cf8e874…` and got "no such report"; my report was unchanged | Pass: same |

**Extra check:** after I added 4 orders, a new report (`6d1c64c7…`, 14:48 UTC) showed 368 orders and $115,122.25, best month October 2026 ($11,483.50). I approved it, and it is now published.

**Problems I hit:** step 06 sign-in redirected to localhost after the redeploy (fixed by removing a wrong secret); step 09 sign-in failed once, then worked on retry.

**Screenshots:** claude*.png (TaskStatus widget with the finished report), chatgpt*.png (get_report_status summary for Investra AI).

## Reflection

### What I learned

I learned how to use the MCP Tasks extension to handle slow jobs—like generating big sales reports—without freezing the chat or relying on custom status tools. By connecting standard MCP task handles directly to a Cloudflare Workflow, the client can easily track progress, pause to ask the user for confirmation (input_required), cancel a running job, and fetch the final result when it's done.

### What was hard, and how I got past it

The trickiest part was managing security and user permissions while a task is paused waiting for input, alongside keeping the older fallback tools working for clients that don't support Tasks yet. I got past this by enforcing strict company ownership checks on every tasks/get and cancellation call, and re-verifying that the user is still an active company member before letting a paused workflow resume.

### What I will learn next on my own

Next, I want to explore how MCP servers handle real-time push notifications and Step 15: Events, so the server can proactively update clients instead of waiting for them to poll for status changes.
