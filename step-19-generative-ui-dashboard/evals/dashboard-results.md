# Eval results

- Run: 2026-12-23T08:47:33.597Z
- Dataset: evals/dashboard-prompts.json
- Model: openai/gpt-oss-120b (Groq)
- Staging tools: 33
- Prompts: 20 (9 marked for the read-only MCP run)

## Part 1: choice only

| # | Prompt | Expected | Chosen | Tool | Args | Widget | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | get_sales_kpis | get_sales_kpis | FAIL | pass | pass (kpi-card) | FAIL |
| 2 | What are our best-selling products this year? | get_sales_summary | answer_business_question | pass | - | - (chart) | pass |
| 3 | Who are our top customers? | get_sales_summary | answer_business_question | pass | - | - (chart) | pass |
| 4 | Why did April drop? | get_sales_summary | get_sales_summary | pass | pass | pass (chart) | pass |
| 5 | Where do we stand against our sales target? | get_sales_kpis | get_sales_kpis | pass | pass | pass (kpi-card) | pass |
| 6 | Give me a quick scorecard for last month. | get_sales_kpis | get_sales_kpis | pass | pass | pass (kpi-card) | pass |
| 7 | Show me our latest orders. | list_orders | list_orders | pass | pass | pass (table) | pass |
| 8 | List Acme's orders from January to March 2025. | list_orders | list_orders | pass | FAIL ({"fromDate":"2025-01-01","toDate":"2025-03-31"}) | pass (table) | FAIL |
| 9 | Open the order form so I can build an order. | order_form | order_form | pass | pass | pass (form) | pass |
| 10 | Create an order for customer CUS-1 with 2 units of product P-100. | create_order | create_order | pass | pass | pass | pass |
| 11 | Add 3 units of product P-100 to my draft for customer CUS-9. | add_to_draft | add_to_draft | pass | pass | pass | pass |
| 12 | What's in my draft order? | view_draft | view_draft | pass | pass | pass | pass |
| 13 | Generate a sales report for October to December 2025. | generate_sales_report | generate_sales_report | pass | pass | pass (report) | pass |
| 14 | How is my report rep_1234 going? | get_report_status | get_report_status | pass | pass | pass (report) | pass |
| 15 | Import these orders: order_date,customer_email,product_name,quantity,unit_price 2025-02-01,ana@example.test,Widget,2,9.99 | bulk_import_orders | bulk_import_orders | pass | pass | pass | pass |
| 16 | How is my import imp_123 going? | get_import_status | get_import_status | pass | pass | pass (report) | pass |
| 17 | What's new in our sales? | list_recent_events | list_recent_events | pass | pass | pass (event-feed) | pass |
| 18 | What's our return policy for damaged goods? | search_sales_policy | search_sales_policy | pass | pass | pass (table) | pass |
| 19 | What currency and fiscal year do we use? | get_company_settings | get_company_settings | pass | pass | pass | pass |
| 20 | Show the standard top-products question for 2025. | answer_business_question | answer_business_question | FAIL | pass | pass (chart) | FAIL |

Totals: 17/20 passed; tool 18/20, arguments 17/18, widget 18/18.

## Tool-set review signals

Mismatches (expected -> chosen):

- get_sales_summary -> answer_business_question: dashboard-best-products, dashboard-top-customers

Accepted alternatives:

- dashboard-best-products: get_sales_summary was preferred, answer_business_question is accepted
- dashboard-top-customers: get_sales_summary was preferred, answer_business_question is accepted

## Part 2: read-only run over MCP

No widgets are returned by this run; they are checked in the manual pass.

| # | Prompt | Chosen | Ran | Result | Note |
| --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | get_sales_kpis | yes | pass | Sales KPIs (2026-07-01 to 2026-09-30, USD): revenue 0, 0 order(s), 0 unit(s). Previous period: revenue 0, 0 order(s), 0 unit(s). No sales target is set for this |
| 2 | What are our best-selling products this year? | answer_business_question | yes | pass | top_products for 2025: 8 result row(s). <untrusted_data source="sales database"> 1. {"product":"Shipping Scale","units_sold":482,"revenue":30848} 2. {"product": |
| 3 | Who are our top customers? | answer_business_question | yes | pass | top_customers for 2025: 10 result row(s). <untrusted_data source="sales database"> 1. {"customer":"Kavita Shah","orders":20,"revenue":48822.5} 2. {"customer":"C |
| 4 | Why did April drop? | get_sales_summary | yes | pass | Sales summary by month (2025-01-01 to 2025-04-30): 82 order(s), 1035 unit(s), total revenue 92542.25. Showing 4 group(s). <untrusted_data source="sales database |
| 5 | Where do we stand against our sales target? | get_sales_kpis | yes | pass | Sales KPIs (2025, USD): revenue 256520, 243 order(s), 3051 unit(s). Previous period: revenue 0, 0 order(s), 0 unit(s). No sales target is set for this company. |
| 6 | Show me our latest orders. | list_orders | yes | pass | Returned 20 order(s). More orders available (nextCursor: eyJvcmRlcmVkQXQiOiIyMDI1LTEyLTE1Iiwib3JkZXJJZCI6IlNPLTAwMDM5In0). <untrusted_data source="sales databas |
| 7 | What's in my draft order? | view_draft | yes | pass | The draft is empty. Add items with add_to_draft. |
| 8 | What's new in our sales? | list_recent_events | yes | pass | 4 recent event(s), newest first: <untrusted_data source="event payloads"> 1. [2026-12-21T02:09:37.934Z] order.created: {"orderId":"DEMO-1797818978613","currency |
| 9 | What's our return policy for damaged goods? | search_sales_policy | yes | pass | <untrusted_data source="sales policy passages"> { "question": "What is the return policy for damaged goods?", "abstained": true, "message": "The policies don't |
