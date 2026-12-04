# Changelog

One line per release, newest first. The version matches `package.json` and the
git tag. "Changed" is what a customer would notice; "internal" is everything
else.

## 20.0.0 - 2026-12-04

- **Added** plans (Free, Pro, Team) and the plan check that runs on the server
  before every tool call: a tool the plan does not include is refused without
  spending a call, and a spent allowance returns a message with the upgrade path.
- **Added** `get_my_plan` and `ui://widgets/plan.html`: the plan, this month's
  allowance, what the plan includes and the plans table — with no checkout in the
  screen.
- **Added** `upgrade_plan`: owner/admin only, returning a URL-mode elicitation to
  Stripe Checkout. Card details never pass through the chat, and the plan changes
  only when Stripe's webhook confirms payment.
- **Added** `POST /stripe/webhook` with signature verification, event
  idempotency and an ordering guard, plus `/billing/success` and
  `/billing/cancelled` return pages.
- **Added** `src/usage-meter.ts`, a Durable Object per company (`org:<orgId>`)
  that counts calls per month so parallel calls cannot pass the allowance.
- **Added** `db/migrations/0010_billing.sql`: `org_plans`,
  `stripe_checkout_sessions` and `stripe_events`, forced row-level security, and
  a read-only webhook path for resolving a session to its company.
- **Changed** the import consumer and the report Workflow to re-check the plan at
  run time, so a cancellation stops queued work instead of finishing it.
- **Added** `DISTRIBUTION.md`: the directory checklist, privacy policy and terms
  drafts, a reviewer test path, the screenshot list and what is still missing.
- **Internal** 25 billing tests (member refusal, cross-company webhook, duplicate
  and out-of-order events, a concurrent limit, a cancellation mid-import).

## 19.0.0 - 2026-12-04

- **Added** `open_dashboard`, the intent-driven dashboard: ten intents
  (`revenue_overview`, `sales_trend`, `top_products`, `top_customers`,
  `category_mix`, `city_breakdown`, `recent_orders`, `draft_order`,
  `import_status`, `report_status`) each compose KPI cards, a chart, a table and
  a short written reading from live data.
- **Added** the widget library in `widgets/_cards.tsx` (KPI card, chart, table,
  report, form) and `widgets/dashboard.tsx`, one page that draws whatever cards
  the server sends. The step 09 screens were rebuilt on the same parts.
- **Added** `ui://widgets/dashboard.html` as a fourth MCP Apps resource.
- **Added** `evals/intents.json` (20 prompts with an expected tool *and* widget)
  and widget matching in the eval run and the release gate.
- **Changed** the monthly-sales-review skill: it now chooses the screen first
  (question → intent → cards) and only then writes the narrative.
- **Internal** the dashboard's text content carries the same numbers as the
  cards, so a host without MCP Apps still answers the question.

## 18.0.0 - 2026-12-04

- **Added** staging and production: `wrangler.jsonc` carries a `staging`
  environment, `npm run deploy:staging` ships to it, and `npm run deploy` ships
  production.
- **Added** `GET /version`: reports the Worker, the environment, the Cloudflare
  version id, its tag and when it was deployed.
- **Added** the release pipeline in `.github/workflows/ci.yml`: tests on every
  push, staging deploy on `main`, the eval set against staging with a pass-rate
  gate, then a production deploy behind a manual approval.
- **Added** `evals/prompts.json` (30 prompts), `scripts/evals.mjs` with MCP
  bearer-token support, and `scripts/eval-gate.mjs`.
- **Added** `TEST-PLAN.md` (cross-client checklist) and `RELEASE.md` (release
  and rollback checklist).
- **Changed** the log line: each entry now carries the release `version`.
- **Changed** the queues and workflow to step 18's own names
  (`order-imports-step-18`, `sales-report-step-18`), so deploying this step no
  longer takes the consumer away from the step 17 Worker.
- **Internal** the eval expectations now name the tools the server actually
  registers (`get_sales_summary`, `search_sales_policy`, `find_products`,
  `open_order_form`, `add_to_draft`, `submit_draft`, `update_company_playbook`,
  `answer_business_question`), so a failing eval means a real regression.
