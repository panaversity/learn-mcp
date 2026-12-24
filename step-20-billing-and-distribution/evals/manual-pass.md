# Manual pass: claude.ai, Claude Desktop and ChatGPT (evals/prompts.json)

The automated eval checks tool choice. This pass checks what only a real host shows:
widget rendering, confirmations, task polling and client-specific tool loading.

Connect each client to the staging `/mcp` URL, sign in, choose a test company, and run
every prompt. Record **pass**, **fallback** or **fail** per client:

- **pass**: the right tool ran, the expected widget rendered, and the answer was sensible.
- **fallback**: the client does not support the widget, and the text answer was still correct.
- **fail**: anything else. Note what happened in Notes.

Also check, once per client:

- Every widget renders: KPI card, table, chart, order form, report, event feed.
- Destructive tools ask for confirmation (`clear_draft`, `remove_member`, `add_policy_document`).
- `generate_sales_report` returns a task that the report widget tracks.
- The event feed's buttons (start a report, show a customer's orders) work.
- The order form submits through `create_order`.
- Every tool is loaded: no "tool not found" for any prompt.

| # | Prompt | Expected tool and widget | What to expect | claude.ai | Claude Desktop | ChatGPT | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Show me our latest orders. | list_orders -> table |  | | | | |
| 2 | List all orders from customer Acme between 1 January and 31 March 2025. | list_orders -> table |  | | | | |
| 3 | Show me revenue by month for 2025. | get_sales_summary -> chart |  | | | | |
| 4 | Which products sold the most from 2025-01-01 to 2025-03-31? | get_sales_summary -> chart |  | | | | |
| 5 | Show total sales by customer for 2025. | get_sales_summary -> chart (or get_sales_summary, answer_business_question) |  | | | | |
| 6 | Answer the standard question for the best-selling products in 2025. | answer_business_question -> chart (or answer_business_question, get_sales_summary) |  | | | | |
| 7 | Compare the flat spreadsheet with the normalized tables for monthly revenue in 2025. | compare_designs |  | | | | |
| 8 | What does our return policy say about refunds? | search_sales_policy -> table |  | | | | |
| 9 | Find something we sell for keeping vaccines cold. | find_products |  | | | | |
| 10 | What columns are in the orders table? | describe_schema |  | | | | |
| 11 | Who is on my team? | list_company_members |  | | | | |
| 12 | Which companies am I a member of? | list_my_companies |  | | | | |
| 13 | What currency and fiscal year do we use? | get_company_settings |  | | | | |
| 14 | Set our currency to EUR, the fiscal year start to April 1, and the large-order threshold to 25000. | update_company_settings |  | | | | |
| 15 | Update our playbook: monthly target 250000, product terms 'Net 30; no returns after 30 days', sign-off steps 'Manager approval before shipping'. | update_company_playbook |  | | | | |
| 16 | Invite sara@example.com to our company as a member. | invite_member |  | | | | |
| 17 | Remove tom@example.com from the company. | remove_member |  | | | | |
| 18 | Add 3 units of product P-100 to my draft for customer CUS-9. | add_to_draft |  | | | | |
| 19 | What is in my draft order? | view_draft |  | | | | |
| 20 | Submit my draft order. | submit_draft |  | | | | |
| 21 | Discard my draft order. | clear_draft |  | | | | |
| 22 | Open the order form so I can build an order. | order_form -> form |  | | | | |
| 23 | Create an order for customer CUS-1 with 2 units of product P-100. | create_order |  | | | | |
| 24 | Start the year-end sales report for 2025. | start_sales_report |  | | | | |
| 25 | Generate a sales report for October to December 2025. | generate_sales_report -> report |  | | | | |
| 26 | How is my report rep_1234 going? | get_report_status -> report |  | | | | |
| 27 | Approve report rep_1234 with the note 'year-end sign-off'. | approve_report |  | | | | |
| 28 | Import these orders: order_date,customer_email,product_name,quantity,unit_price 2025-02-01,ana@example.test,Widget,2,9.99 | bulk_import_orders |  | | | | |
| 29 | What sales amount triggers our monthly alert? | get_event_threshold |  | | | | |
| 30 | What's new in our sales? | list_recent_events -> event-feed |  | | | | |
