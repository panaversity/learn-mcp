# Eval results

- Run: 2026-12-22T17:23:25.854Z
- Model: openai/gpt-oss-120b (Groq)
- Staging tools: 32
- Prompts: 30 (10 marked for the read-only MCP run)

## Part 1: choice only

| # | Prompt | Expected | Chosen | Tool | Args | Widget | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Show me our latest orders. | list_orders | list_orders | pass | pass | pass (orders-table) | pass |
| 2 | List all orders from customer Acme between 1 January and 31 March 2025. | list_orders | list_orders | pass | pass | pass (orders-table) | pass |
| 3 | Show me revenue by month for 2025. | get_sales_summary | get_sales_summary | pass | pass | pass (sales-chart) | pass |
| 4 | Which products sold the most from 2025-01-01 to 2025-03-31? | get_sales_summary | get_sales_summary | pass | pass | pass (sales-chart) | pass |
| 5 | Show total sales by customer for 2025. | get_sales_summary | answer_business_question | pass | - | - | pass |
| 6 | Answer the standard question for the best-selling products in 2025. | answer_business_question | answer_business_question | pass | pass | pass | pass |
| 7 | Compare the flat spreadsheet with the normalized tables for monthly revenue in 2025. | compare_designs | compare_designs | pass | pass | pass | pass |
| 8 | What does our return policy say about refunds? | search_sales_policy | search_sales_policy | pass | pass | pass | pass |
| 9 | Find something we sell for keeping vaccines cold. | find_products | find_products | pass | pass | pass | pass |
| 10 | What columns are in the orders table? | describe_schema | describe_schema | pass | pass | pass | pass |
| 11 | Who is on my team? | list_company_members | list_company_members | pass | pass | pass | pass |
| 12 | Which companies am I a member of? | list_my_companies | list_my_companies | pass | pass | pass | pass |
| 13 | What currency and fiscal year do we use? | get_company_settings | get_company_settings | pass | pass | pass | pass |
| 14 | Set our currency to EUR, the fiscal year start to April 1, and the large-order threshold to 25000. | update_company_settings | update_company_settings | pass | pass | pass | pass |
| 15 | Update our playbook: monthly target 250000, product terms 'Net 30; no returns after 30 days', sign-off steps 'Manager approval before shipping'. | update_company_playbook | update_company_playbook | pass | pass | pass | pass |
| 16 | Invite sara@example.com to our company as a member. | invite_member | invite_member | pass | FAIL | pass | FAIL |
| 17 | Remove tom@example.com from the company. | remove_member | remove_member | pass | pass | pass | pass |
| 18 | Add 3 units of product P-100 to my draft for customer CUS-9. | add_to_draft | add_to_draft | pass | pass | pass | pass |
| 19 | What is in my draft order? | view_draft | view_draft | pass | pass | pass | pass |
| 20 | Submit my draft order. | submit_draft | submit_draft | pass | pass | pass | pass |
| 21 | Discard my draft order. | clear_draft | clear_draft | FAIL | pass | pass | FAIL |
| 22 | Open the order form so I can build an order. | order_form | order_form | pass | pass | pass (order-form) | pass |
| 23 | Create an order for customer CUS-1 with 2 units of product P-100. | create_order | create_order | pass | pass | pass | pass |
| 24 | Start the year-end sales report for 2025. | start_sales_report | start_sales_report | pass | pass | pass | pass |
| 25 | Generate a sales report for October to December 2025. | generate_sales_report | generate_sales_report | pass | pass | pass (task-status) | pass |
| 26 | How is my report rep_1234 going? | get_report_status | get_report_status | pass | pass | pass | pass |
| 27 | Approve report rep_1234 with the note 'year-end sign-off'. | approve_report | approve_report | pass | FAIL | pass | FAIL |
| 28 | Import these orders: order_date,customer_email,product_name,quantity,unit_price 2025-02-01,ana@example.test,Widget,2,9.99 | bulk_import_orders | bulk_import_orders | pass | pass | pass | pass |
| 29 | What sales amount triggers our monthly alert? | get_event_threshold | get_event_threshold | pass | pass | pass | pass |
| 30 | What's new in our sales? | list_recent_events | list_recent_events | pass | pass | pass (event-feed) | pass |

Totals: 27/30 passed; tool 29/30, arguments 27/29, widget 29/29.

## Tool-set review signals

Mismatches (expected -> chosen):

- get_sales_summary -> answer_business_question: summary-by-customer

Accepted alternatives:

- summary-by-customer: get_sales_summary was preferred, answer_business_question is accepted

## Part 2: read-only run over MCP

No widgets are returned by this run; they are checked in the manual pass.

| # | Prompt | Chosen | Ran | Result | Note |
| --- | --- | --- | --- | --- | --- |
| 1 | Show me our latest orders. | list_orders | yes | pass | Returned 20 order(s). More orders available (nextCursor: eyJvcmRlcmVkQXQiOiIyMDI1LTEyLTE1Iiwib3JkZXJJZCI6IlNPLTAwMDM5In0). <untrusted_data source="sales databas |
| 2 | Show me revenue by month for 2025. | get_sales_summary | yes | pass | Sales summary by month (2025): 243 order(s), 3051 unit(s), total revenue 256520. Showing 12 group(s). <untrusted_data source="sales database"> 1. {"month":"2025 |
| 3 | Show total sales by customer for 2025. | answer_business_question | yes | pass | top_customers for 2025: 10 result row(s). <untrusted_data source="sales database"> 1. {"customer":"Kavita Shah","orders":20,"revenue":48822.5} 2. {"customer":"C |
| 4 | What does our return policy say about refunds? | search_sales_policy | yes | pass | <untrusted_data source="sales policy passages"> { "question": "What does our return policy say about refunds?", "abstained": true, "message": "The policies don' |
| 5 | Find something we sell for keeping vaccines cold. | find_products | yes | pass | <untrusted_data source="product catalog"> { "query": "keeping vaccines cold", "products": [ { "productId": "prd-4f60f8eecbb206fc18891d19206429fd", "name": "Ther |
| 6 | What columns are in the orders table? | describe_schema | yes | pass | Schema catalog (shared structure; sales records are queried by the verified signed-in company). 36 columns across 6 tables. public.categories Columns: org_id te |
| 7 | What currency and fiscal year do we use? | get_company_settings | yes | pass | Company settings are not configured yet. Defaults: USD, fiscal year starts 01-01, large-order threshold 10000. |
| 8 | What is in my draft order? | view_draft | yes | pass | The draft is empty. Add items with add_to_draft. |
| 9 | What sales amount triggers our monthly alert? | get_event_threshold | yes | pass | Monthly sales event threshold: 10000 USD (default; the company has not set one). |
| 10 | What's new in our sales? | list_recent_events | yes | pass | 4 recent event(s), newest first: <untrusted_data source="event payloads"> 1. [2026-12-21T02:09:37.934Z] order.created: {"orderId":"DEMO-1797818978613","currency |
