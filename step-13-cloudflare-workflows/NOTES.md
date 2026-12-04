https://learn-mcp-step-13.taha12ok-mcp.workers.dev/mcp

## Step 13: Durable Jobs with Cloudflare Workflows

### What I built
- Added `SalesReportWorkflow` backed by Cloudflare Workflows for durable year-end sales reports.
- Added `start_sales_report` tool: starts a workflow run and returns a run/report id immediately.
- Added `get_report_status` tool: shows current step, status, and published result when ready.
- Added `approve_report` tool: admin-only approval path; workflow waits for approval before publishing.
- Report data is read in pages from Neon via Hyperdrive, tenant-scoped by `org_id` with RLS.
- Workflow re-checks admin role/authority at publish time before finalizing.

### Testing
- Ran typecheck and tests in `step-13-cloudflare-workflows`.
- Deployed to Cloudflare Worker: `learn-mcp-step-13`.
- Verified `/mcp` endpoint works and tested report start/status/approval flow in Claude and ChatGPT.

### Notes
- Workflow steps are durable across retries/waits; approval uses workflow wait/event pattern.
- Cross-tenant access to report IDs is refused; report status is scoped to the same company.
