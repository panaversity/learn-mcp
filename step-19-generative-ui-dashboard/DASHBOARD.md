# Dashboard design: intent-to-UI mapping

This is the design behind this step's generative UI: instead of one fixed widget per tool,
the model chooses and composes widgets from a small library based on what the user actually
asked for. It is a durable technical reference (like `TENANCY.md`/`OBSERVABILITY.md`), not
the course-owned `README.md` — update it as the widget library and tools change in prompts 3
and 4.

## Widget library

Five widget *types*, each reused by more than one tool rather than one-widget-per-tool:

| Widget | Status | Tools it serves |
| --- | --- | --- |
| **KPI card** | new | `get_dashboard_overview` |
| **Table** | generalized from `orders-table.tsx` | `list_orders`, `list_company_members`, `list_recent_events` |
| **Chart** | kept, already generic | `get_sales_summary` |
| **Form** | generalized from `order-form.tsx` | `new_order_form` |
| **Report** | new | `start_sales_report`/`get_report_status`/`approve_report`, `bulk_import_orders`/`get_import_status` |

The three existing widgets each duplicate their own `useApp`/`useHostStyles`/loading-and-error
boilerplate. Prompt 3 pulls that into a shared `widgets/lib/`:

- `useWidgetData.ts` — wraps the repeated `useApp({ appInfo, capabilities, onAppCreated })` +
  `ontoolresult` + connecting/error/empty-state pattern every widget currently writes by hand.
- `theme.ts` — consistent spacing/color tokens on top of `useHostStyles`, so all five widgets
  look like one system instead of three independently-styled ones.
- Shared primitives (`Card`, `EmptyState`, `ErrorState`) every widget type composes from.

`get_dashboard_overview` (new, read-only: total revenue, order count this period, average
order value, top product) is the only net-new tool this design needs. Everything else reuses
an existing tool, pointing a few more of them at a widget via `_meta.ui.resourceUri`
(`list_company_members` and `list_recent_events` currently return plain text only).

`widgets/lib/` (`useWidgetData.ts`, `theme.ts`, `components.tsx`) and all five widget files
(`table.tsx`, `chart.tsx`, `form.tsx`, `kpi-card.tsx`, `report.tsx`) were built in prompt 3. The
Table contract is `{ columns: Array<{key, label}>, rows: Array<Record<string, unknown>>,
nextCursor }`, generic enough that `list_orders`, `list_company_members` and
`list_recent_events` all feed it without the widget itself changing. The Report contract is
`{ title, status, summary?, actions?: Array<{label, tool, arguments?}> }`, where each action
calls back through `app.callServerTool` (the same pattern Form already uses for
`create_order`).

**Wired in prompt 4**: `get_dashboard_overview` (new tool, reuses `answerBusinessQuestion`'s
`average_order_value`/`top_products` queries from `src/sales.ts` for two of its four stats, plus
one new period-scoped query for this month's revenue/order count - see
`getDashboardOverview` in `src/orders.ts`). `list_company_members` and `list_recent_events`
now point at Table (switched from `server.registerTool` to `registerAppTool`, reshaping their
output to the generic `{columns, rows, nextCursor: null}` contract - no pagination on either).
`get_import_status`, `get_report_status` and `approve_report` now point at Report;
`get_report_status` includes an `Approve` action (calling `approve_report`) only while
`status` is `"waiting_approval"`. `bulk_import_orders` and `start_sales_report` stay
unwidgeted - they only return an id for their own `get_*_status` tool to look up, the same
split DASHBOARD.md's intent table already drew between "kick off" and "check on" tools. The
`monthly-sales-review` skill now tells the model to use `get_dashboard_overview` instead for a
bare glance with no detail wanted, keeping the two from overlapping.

## Ten example intents

| # | Example user request | Tool(s) called | Skill | Widget |
| --- | --- | --- | --- | --- |
| 1 | "Show me this quarter's orders" | `list_orders` | — | Table |
| 2 | "Break down revenue by product this quarter" | `get_sales_summary(groupBy: product)` | — | Chart |
| 3 | "Give me a quick snapshot of how we're doing" | `get_dashboard_overview` *(new)* | — | KPI card |
| 4 | "I need to place a new order for Acme Corp" | `new_order_form` → `add_to_draft`/`submit_draft` | — | Form |
| 5 | "Do a full monthly sales review" | `get_sales_summary(month)` → `list_orders` → `answer_business_question` | `monthly-sales-review` | Chart **+** Table **+** narrative text |
| 6 | "Import this batch of orders from a CSV and tell me when it's done" | `bulk_import_orders` → `get_import_status` | — | Report |
| 7 | "Run this month's sales report and get it ready for my approval" | `start_sales_report` → `get_report_status` → `approve_report` | — | Report |
| 8 | "Who's on my team and what are their roles?" | `list_company_members` | — | Table |
| 9 | "What does our policy say about returns on international orders?" | `search_sales_policy` | — | *No widget* — a cited prose answer |
| 10 | "Let me know the moment a big order comes in, and show me what's happened recently" | `subscribe_events` → `list_recent_events` | — | Table |

This set deliberately:
- Reuses the Table widget across three different tools (#1, #8, #10) — proving the
  "composable" claim rather than one-widget-per-tool.
- Exercises the one multi-widget, skill-driven flow already in the codebase (#5), which the
  `monthly-sales-review` skill already composes end to end with a narrative write-up.
- Covers both new widget types: KPI card once (#3), Report twice (#6, #7).
- Includes one intent that correctly renders **no** widget at all (#9): a dashboard that
  forces a widget onto every answer is exactly the "fixed UI" failure mode this step's own
  retrospective (prompt 6) is meant to catch. A cited prose answer from `search_sales_policy`
  is the right output here, not a widget for its own sake.

## Consistency check

- Every widget named in the intents table above has a matching row in the widget-library
  table.
- Every tool named either already exists in `src/index.ts` (28 tools, confirmed by grep
  before this design was written) or is the one net-new tool listed (`get_dashboard_overview`).
- Once prompts 3–4 land: `npx tsc --noEmit` and `npm test` must still pass, and a manual check
  in Claude must confirm at least two of the ten intents above actually render the predicted
  widget, not just return correct data as text.
