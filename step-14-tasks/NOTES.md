https://learn-mcp-step-14.taha12ok-mcp.workers.dev/mcp

## Step 14: Long-Running Work with Tasks

### What I built
- Built on Step 13 Workflow: kept `start_sales_report` and `get_report_status` as fallback tools.
- Added MCP Tasks extension face over the same SalesReport Workflow using `@modelcontextprotocol/server` 2.4.0 protocol handlers.
- Registered task capability: `tasks: { list: {}, cancel: {}, requests: { tools: { call: {} } } }`.
- Added task-capable tool `generate_sales_report` (creates/links report workflow run as a task).
- Implemented task handlers: `tasks/get`, `tasks/result`, `tasks/cancel`, `tasks/update`.
- Task wire format (ext-tasks): flat `resultType: "task"`, `taskId`, `status`, `createdAt`, `lastUpdatedAt`, `ttlMs`, `pollIntervalMs`.
- Status mapping: `published -> completed`, `refused/failed/expired -> failed`, `cancelled -> cancelled`, `awaiting_approval -> input_required`, others -> `working`.
- `tasks/update` forwards admin approval when report is awaiting approval.
- Tenant isolation: task IDs looked up/scoped by company; cross-tenant task access/cancel refused.
- Added `cancelled` report status support (`db/migrations/0008_task_cancelled.sql`, `ReportRuns.cancel`, workflow terminate path).

### Testing
- `npm run typecheck` clean.
- `npm test`: 116/116 tests passing (12 files).
- Deployed to Cloudflare Worker: `learn-mcp-step-14`.
- Tested in Claude and ChatGPT: report/task start, status polling, approval/completion flow.

### Notes
- Used existing Step 14 D1/Hyperdrive resources: D1 `learn-mcp-step-14-auth` (`618f10d5-8ab9-47bb-a0e1-2cac42cf7297`), Hyperdrive `learn-mcp-step-14-neon` (`80e6d1fe14884c08a451bd4833cc74d2`).
- `claude.png` and `chatgpt.png` screenshots included in step folder.
