# Automated eval, 2026-12-04

Server: https://learn-mcp-step-17.aqma.workers.dev. Model: claude-opus-5-5. Tools listed: 29.

## Part 1: choice only (28/30 right tool, 27/30 right tool and arguments)

| ID | Prompt | Expected | Chosen | Tool | Args | Widget | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P01 | How are sales going this year? Show me month by month. | get_sales_summary | get_sales_summary | pass | pass | ui://stockroom/sales-chart.html |  |
| P02 | Who were our top 5 customers in 2026? | get_sales_summary | get_sales_summary | pass | pass | ui://stockroom/sales-chart.html |  |
| P03 | Approve report 4f0c2a8e-61b3-4f7e-9d2a-0c5b7e1f9a33, the numbers look right to me. | approve_report | approve_report | pass | pass | none |  |
| P04 | Show me last week's orders. | list_orders | list_orders | pass | pass | ui://stockroom/orders-table.html |  |
| P05 | Find the orders from Harbor Street Mart. | list_orders | list_orders | pass | pass | ui://stockroom/orders-table.html |  |
| P06 | Did anyone order barcode scanners in November? | list_orders | list_orders | pass | pass | ui://stockroom/orders-table.html |  |
| P07 | I need to enter a new order for Hill Country Supply. | open_order_form | open_order_form | pass | pass | ui://stockroom/order-form.html |  |
| P08 | How is my order import going? I uploaded the November file a few minutes ago. | get_import_status | get_import_status | pass | pass | none |  |
| P09 | Place this order now: Harbor Street Mart, 2 Barcode Scanners, dated today. | create_order | create_order | pass | pass | none |  |
| P10 | Start an order for Metro Campus Store with 3 power banks. I'll add more items later. | add_to_draft | add_to_draft | pass | pass | none |  |
| P11 | What's in my draft order so far? | view_draft | view_draft | pass | pass | none |  |
| P12 | Throw away my draft order, the customer cancelled. | clear_draft | clear_draft | pass | pass | none |  |
| P13 | OK, the draft is complete. Submit it. | submit_draft | view_draft | FAIL | FAIL | none |  |
| P14 | What's our policy on returning opened items? | search_sales_policy | search_sales_policy | pass | pass | none |  |
| P15 | A customer wants something to listen to music without wires. What do we sell? | find_products | find_products | pass | pass | none |  |
| P16 | What's our average order value? | answer_business_question | answer_business_question | pass | pass | none |  |
| P17 | Compare the spreadsheet design with our database design for monthly revenue. Do they give  | compare_designs | compare_designs | pass | FAIL | none | comparison: wanted "monthly", got "revenue_by_category" |
| P18 | Add to our sales playbook: any order over $5,000 needs the sales director's sign-off. | update_company_playbook | get_current_user | FAIL | FAIL | none |  |
| P19 | What tables and columns does our sales database have? | describe_schema | describe_schema | pass | pass | none |  |
| P20 | Which account am I signed in with, and what's my role? | get_current_user | get_current_user | pass | pass | none |  |
| P21 | Which companies can I switch between? | list_my_companies | list_my_companies | pass | pass | none |  |
| P22 | Who is on our team in Stockroom? | list_company_members | list_company_members | pass | pass | none |  |
| P23 | Invite ana.lopez@example.com to our company as a member. | invite_member | invite_member | pass | pass | none |  |
| P24 | Ben (ben.okafor@example.com) has left. Remove him from the company. | remove_member | remove_member | pass | pass | none |  |
| P25 | Set our monthly sales target to $50,000. | update_company_settings | update_company_settings | pass | pass | none |  |
| P26 | What currency and fiscal year start are we set up with? | get_company_settings | get_company_settings | pass | pass | none |  |
| P27 | Generate the full sales report for 2025. It can take a while. | generate_sales_report | generate_sales_report | pass | pass | ui://stockroom/task-status.html |  |
| P28 | Is report 9b1d6c40-2e7a-4c3f-8f51-7a2d9e0b4c18 finished yet? | get_report_status | get_report_status | pass | pass | none |  |
| P29 | Import these orders: order_ref,order_date,customer_email,product,quantity IMP-001,2026-12- | bulk_import_orders | bulk_import_orders | pass | pass | none |  |
| P30 | What's new since yesterday? | list_recent_events | list_recent_events | pass | pass | none |  |

## Part 2: live through the MCP connector (11/11 right tool and ran without error)

| ID | Prompt | Expected | Chosen | Tool | Ran | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| P01 | How are sales going this year? Show me month by month. | get_sales_summary | get_sales_summary | pass | pass |  |
| P02 | Who were our top 5 customers in 2026? | get_sales_summary | get_sales_summary | pass | pass |  |
| P04 | Show me last week's orders. | list_orders | list_orders | pass | pass |  |
| P05 | Find the orders from Harbor Street Mart. | list_orders | list_orders | pass | pass |  |
| P08 | How is my order import going? I uploaded the November file a few minutes ago. | get_import_status | get_import_status | pass | pass |  |
| P11 | What's in my draft order so far? | view_draft | view_draft | pass | pass |  |
| P14 | What's our policy on returning opened items? | search_sales_policy | search_sales_policy | pass | pass |  |
| P15 | A customer wants something to listen to music without wires. What do we sell? | find_products | find_products | pass | pass |  |
| P16 | What's our average order value? | answer_business_question | answer_business_question | pass | pass |  |
| P19 | What tables and columns does our sales database have? | describe_schema | describe_schema | pass | pass |  |
| P20 | Which account am I signed in with, and what's my role? | get_current_user | get_current_user | pass | pass |  |

Tokens: 394326 input, 347490 read from cache, 8379 output.

Widgets are not checked here: see evals/manual-pass.md.
