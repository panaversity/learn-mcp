# The intent-driven dashboard

Step 19's brief: a person asks in plain language, and the model chooses and fills
the right screen with live data, in Claude and in ChatGPT. This file is the
design record and the intent map. The bootcamp's `README.md` is unchanged.

## The architecture

```
person's question
      │
      ▼
model reads the tool list ────► open_dashboard(intent, from?, to?)
      │                                   │
      │                                   ▼
      │                    buildDashboard()  (src/dashboard.ts)
      │                     one company transaction: db.forTenant(orgId)
      │                       ├─ Neon: sales, orders (fixed SQL, company as $1)
      │                       ├─ Durable Object: the caller's draft order
      │                       ├─ Neon: imports and import_rows (background work)
      │                       └─ Neon: reports (the Workflow's output)
      │                                   │
      │                                   ▼
      │                    cards: kpi | chart | table | report
      │                                   │
      ▼                                   ▼
text content (markdown)          ui://widgets/dashboard.html
for every host                   widgets/dashboard.tsx → widgets/_cards.tsx
```

Four decisions carry the step:

1. **The screen is data.** `buildDashboard` returns cards, not HTML. The widget
   library draws four kinds and nothing else, so an intent cannot put arbitrary
   markup into the chat, and a new intent is a new composition rather than a new
   bundle.
2. **Intent over navigation.** There are ten intents and no menus. The model picks
   one from the tool's `intent` enum, whose description is written for it.
3. **One company, always.** The tool runs inside `db.forTenant`, and every
   statement takes the company as `$1`; row-level security is the second lock.
   The draft and the two per-user reads use the caller's own ids from the token,
   never from the tool's arguments.
4. **The text stands alone.** Every card is also written as markdown in the tool's
   `content`, so a host without MCP Apps still answers the question.

## The ten intents

| Intent | Question it answers | Cards | Source |
| --- | --- | --- | --- |
| `revenue_overview` | How is the business doing? | KPI ×4, chart | Neon |
| `sales_trend` | Are we growing? | chart, report | Neon |
| `top_products` | What sells best? | chart, table | Neon |
| `top_customers` | Who buys most? | chart, table | Neon |
| `category_mix` | Which categories earn? | chart, table | Neon |
| `city_breakdown` | Where are our customers? | chart, table | Neon |
| `recent_orders` | What came in lately? | table | Neon |
| `draft_order` | What is in my draft? | report, table | Durable Object |
| `import_status` | How is my bulk import going? | report, table | Queue tables |
| `report_status` | How is the annual report? | report, KPI, table | Workflow |

## The composable library

`widgets/_cards.tsx` is the vocabulary: `KpiCard`, `ChartCard`, `TableCard`,
`ReportCard` and `FormCard`, all framed by `Screen`. They share three formats
(`money`, `count`, `text`), one props shape (`title`, `note`, then data) and the
host's CSS variables for colour, so the same parts read correctly in light and
dark, in Claude and in ChatGPT.

The three step 09 screens were rewritten on top of the same parts, which is why
the dashboard and the older screens now look like one product:

| Screen | Resource | Tool |
| --- | --- | --- |
| Dashboard | `ui://widgets/dashboard.html` | `open_dashboard` |
| Sales chart | `ui://widgets/sales-chart.html` | `get_sales_summary` |
| Orders table | `ui://widgets/orders-table.html` | `list_orders` |
| Order form | `ui://widgets/order-form.html` | `open_order_form` |

## Intent-to-UI mapping in the model's hands

The mapping lives in three places, and they have to agree:

- **The tool description** says when to choose a screen over a single answer.
- **The `intent` enum descriptions** say, per intent, what the person is asking
  and what will appear (in `DASHBOARD_INTENT_GUIDE`).
- **The skill** (`skills/monthly-sales-review/SKILL.md`) gives the model the
  table it needs during a review: question → intent → what appears.

## The evaluation

`evals/intents.json` holds 20 realistic prompts with the expected tool and widget
for each: 15 for `open_dashboard` across the ten intents, plus five that must
*not* open the dashboard (`view_draft`, `open_order_form`, `get_sales_summary`,
`list_orders`, `get_import_status`). The last five are the regression guard: a
model that answers everything with a dashboard has stopped choosing.

`npm run evals` runs both sets through the Claude API's MCP connector and writes
`evals/results.json`; `npm run eval:gate` fails the release when tool choice or
widget match falls below `EVAL_MIN_PASS_RATE` (default 0.9). `EVAL_SET=intents`
runs only this step's set.

`test/dashboard.test.ts` covers the same ground without an API key: every intent
produces cards of the kinds its guide promises, every query carries the company
as `$1`, nothing writes, and the empty states are cards rather than errors.

## Where a fixed UI is still right

The honest half of generative UI:

- **An order form.** A form has to be the same every time: same fields, same
  validation, same Save button. Regenerating it per request would be worse for
  the person and harder to secure. It stays a fixed widget, and its Save still
  calls `create_order` so the write runs with the person's token.
- **A paginated list.** "The next page" needs a cursor and a stable layout, not a
  new composition. `list_orders` keeps its fixed table.
- **Anything destructive.** Confirmations are deliberate, explicit and text-first
  (step 16); a screen is the wrong place to make an irreversible action feel
  casual.
- **A first-time user.** Someone who does not yet know what to ask benefits from
  examples ("show me the revenue overview") more than from an empty box. The
  intent names in the tool description are that help.
