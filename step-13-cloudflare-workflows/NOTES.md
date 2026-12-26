# Step 13 notes: Durable jobs with Cloudflare Workflows

Live `/mcp` URL: https://learn-mcp-step-13.bashartc14.workers.dev/mcp

## What I built

- `SalesReportWorkflow` (`learn-mcp-step-13-sales-report`): reads a year of orders in pages, totals by month, product and customer, saves the report, waits for a manager's approval, re-checks authority, then publishes.
- Tools: `start_sales_report`, `get_report_status`, `approve_report`.
- Table: `public.sales_reports` (migration `0012_sales_reports.sql`).

## Practice questions

Practice: 

## Things to remember

- 

## Reflection

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
