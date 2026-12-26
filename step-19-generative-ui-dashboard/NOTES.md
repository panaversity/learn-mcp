https://learn-mcp-step-19.bashartc14.workers.dev/mcp

# Step 19: Generative UI: An Intent-Driven Sales Dashboard

## Deployment

- Worker: `learn-mcp-step-19` (version `1a262006-6d22-48d2-97e5-5bfecd9d78c5`, deployed 2026-12-23)
- Live `/mcp`: https://learn-mcp-step-19.bashartc14.workers.dev/mcp
- Own resources: KV `learn-mcp-step-19-settings` (`80edd6d2…`), queues `learn-mcp-step-19-order-imports`
  (+ `-dlq`) and `learn-mcp-step-19-events` (+ `-dlq`), Durable Object `UserState`,
  Workflow `learn-mcp-step-19-sales-report`
- Reused (free-plan limits): the step-11 D1 auth database, the shared Neon branch and both
  Hyperdrive configs. `BETTER_AUTH_URL` is this step's URL.

## What I built

- A composable widget library in `widgets/`: `kpi-card` (new), `table`, `chart`, `form`,
  `report` and `event-feed`, all on shared parts (`shared/contract.ts`, `format.ts`,
  `read.ts`, `components.tsx`, `styles.css`): one envelope of props, one number format,
  one set of header/metric/table/bar/progress components.
- New tool `get_sales_kpis`: period totals, the previous period's totals, the change and
  progress against the company's monthly sales target (from the playbook).
- More tools linked to widgets: `answer_business_question` -> chart,
  `search_sales_policy` -> table, `get_report_status` and `get_import_status` -> report.
- `monthly-sales-review` now routes ten dashboard intents to their tools and widgets
  (see its "Route each intent to tools and widgets" table).

## Eval

- Dataset: `evals/dashboard-prompts.json` (20 prompts, each with its expected tool and widget;
  9 marked for the read-only MCP run). Run with `npm run evals:dashboard`; the manual pass for
  Claude and ChatGPT is `evals/dashboard-manual-pass.md`.
- Result (`evals/dashboard-results.md`, Groq `openai/gpt-oss-120b`): **17/20 passed**;
  tool 18/20, arguments 17/18, widget 18/18. Part 2 (read-only calls): **9/9 passed**.
- Open failures: `dashboard-quarter-review` and `dashboard-standard-question` had the right
  tool, args and widget, but the model's tool call was invalid (Groq `tool_use_failed`);
  `dashboard-acme-q1` chose `list_orders` but dropped the customer filter (only the dates).
- Manual pass in claude.ai, Claude Desktop and ChatGPT: not recorded yet. The table now in
  `evals/dashboard-manual-pass.md` is the earlier 30-prompt automated run (2026-12-22, Groq),
  not client results, so the client columns still have to be filled from a real pass.
- Screenshots: `claude.png` is in the step folder; `chatgpt.png` is still missing.

## How to run it

- `npm install`, then `npm run dev` for the local Worker (MCP Inspector against `/mcp`).
- `npm test` (Workers-runtime tests) and `npm run typecheck`.
- `npm run evals:dashboard` for the dashboard prompt set (needs `GROQ_API_KEY`,
  `EVAL_MCP_URL` and `EVAL_MCP_TOKEN` in `.dev.vars`), `npm run evals:dashboard:dry` to
  validate the set without network.
- `npm run deploy` to publish the Worker; secrets are set with `cf workers secrets update`.

## Practice questions

Practice: (write your answers here, one line, before opening the answers)

## Reflection

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
