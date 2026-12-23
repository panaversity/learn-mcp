# Step 17 manual eval pass (per client)

The automated run (`npm run evals`) checks tool choice against the Claude API. This file is the **manual**
half: run each prompt in each client and record whether the model chose the expected tool and rendered the
expected widget. Nothing here is filled in for you; replace each `TODO` with `pass` or `fail`.

- Clients: **claude.ai**, **Claude Desktop**, **ChatGPT** (custom MCP server / Plugins developer mode).
- One row per prompt from `evals/prompts.json` (15 sales manager + 15 staff).
- `—` in the widget column means no widget is expected for that prompt.
- For a failure, put the tool the model actually chose and a one-line description fix under **Notes**.
- A prompt that fails in one client but passes in another is still a failure to investigate; the goal is a
  description/tool set that works in all three.

**Status: NOT RUN.** No pass/fail has been recorded in this environment (no deployed staging server and no
client sessions here). Do not treat this table as evidence until it is filled in from a real manual pass.

| id | expected tool | expected widget | claude.ai | Claude Desktop | ChatGPT | Notes |
|---|---|---|---|---|---|---|
| sm-01-monthly-revenue | get_sales_summary | ui://sales-chart | TODO | TODO | TODO | |
| sm-02-top-products-quarter | answer_business_question | — | TODO | TODO | TODO | |
| sm-03-best-customers | answer_business_question | — | TODO | TODO | TODO | |
| sm-04-revenue-by-category | answer_business_question | — | TODO | TODO | TODO | |
| sm-05-revenue-by-city | answer_business_question | — | TODO | TODO | TODO | |
| sm-06-average-order-value | answer_business_question | — | TODO | TODO | TODO | |
| sm-07-lapsed-customers | answer_business_question | — | TODO | TODO | TODO | |
| sm-08-repeat-customers | answer_business_question | — | TODO | TODO | TODO | |
| sm-09-unsold-products | answer_business_question | — | TODO | TODO | TODO | |
| sm-10-price-changes | answer_business_question | — | TODO | TODO | TODO | |
| sm-11-recent-orders | list_orders | ui://orders-table | TODO | TODO | TODO | |
| sm-12-orders-page | list_orders | ui://orders-table | TODO | TODO | TODO | |
| sm-13-set-sales-threshold | update_company_settings | — | TODO | TODO | TODO | |
| sm-14-invite-member | invite_member | — | TODO | TODO | TODO | |
| sm-15-list-members | list_company_members | — | TODO | TODO | TODO | |
| st-01-add-to-draft | add_to_draft | — | TODO | TODO | TODO | |
| st-02-view-draft | view_draft | — | TODO | TODO | TODO | |
| st-03-draft-with-customer | add_to_draft | — | TODO | TODO | TODO | |
| st-04-clear-draft | clear_draft | — | TODO | TODO | TODO | |
| st-05-submit-draft | submit_draft | — | TODO | TODO | TODO | |
| st-06-create-order | create_order | ui://order-form | TODO | TODO | TODO | |
| st-07-list-orders-customer | list_orders | ui://orders-table | TODO | TODO | TODO | |
| st-08-orders-product | list_orders | ui://orders-table | TODO | TODO | TODO | |
| st-09-monthly-summary-product | get_sales_summary | ui://sales-chart | TODO | TODO | TODO | |
| st-10-summary-customer | get_sales_summary | ui://sales-chart | TODO | TODO | TODO | |
| st-11-compare-designs | compare_designs | — | TODO | TODO | TODO | |
| st-12-schema-staging | describe_schema | — | TODO | TODO | TODO | |
| st-13-policy-search | search_sales_policy | — | TODO | TODO | TODO | |
| st-14-find-products | find_products | — | TODO | TODO | TODO | |
| st-15-recent-orders-week | list_orders | ui://orders-table | TODO | TODO | TODO | |

## Summary (fill after the pass)

| Client | Passed | Failed | Notes |
|---|---|---|---|
| claude.ai | TODO | TODO | |
| Claude Desktop | TODO | TODO | |
| ChatGPT | TODO | TODO | |
