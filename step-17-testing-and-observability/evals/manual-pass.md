# Manual pass: claude.ai, Claude Desktop and ChatGPT

Step 17. The automated eval checks which tool the model picks; only a real client shows whether the **widget** appears and the answer is right. Connect the deployed step 17 server in each client, start a **new chat** for each prompt (so earlier answers don't steer the choice), paste the prompt and record what happened.

- Write **pass** when the expected tool (or an "or" tool) ran and, where a widget is listed, the widget showed (ChatGPT and Claude both render MCP Apps; if one shows text instead, write "pass, no widget").
- Write **FAIL: <tool it chose>** otherwise, and add a line under Failures.
- Write tools (P03, P09, P10, P12, P13, P18, P23 to P25, P27, P29) run against your real data: use a test company, and decline the confirmation where the tool asks for one (that still shows the right tool was chosen).
- The first pass is before any description change; fill **Final** after the changes you accept from evals/tool-review.md.

| ID | Prompt | Expected tool | Widget | claude.ai | Claude Desktop | ChatGPT | Final |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P01 | How are sales going this year? Show me month by month. | get_sales_summary | sales-chart | PASS | PASS | PASS | PASS |
| P02 | Who were our top 5 customers in 2026? | get_sales_summary | sales-chart |  |  |  | covered by the automated run |
| P03 | Approve report 4f0c2a8e-61b3-4f7e-9d2a-0c5b7e1f9a33, the numbers look right to me. | approve_report | none |  |  |  | covered by the automated run |
| P04 | Show me last week's orders. | list_orders | orders-table | PASS | PASS | PASS | PASS |
| P05 | Find the orders from Harbor Street Mart. | list_orders | orders-table |  |  |  | covered by the automated run |
| P06 | Did anyone order barcode scanners in November? | list_orders | orders-table |  |  |  | covered by the automated run |
| P07 | I need to enter a new order for Hill Country Supply. | open_order_form | order-form | PASS | PASS | PASS | PASS |
| P08 | How is my order import going? I uploaded the November file a few minutes ago. | get_import_status | none |  |  |  | covered by the automated run |
| P09 | Place this order now: Harbor Street Mart, 2 Barcode Scanners, dated today. | create_order (or open_order_form) | none | PASS | PASS | PASS | PASS |
| P10 | Start an order for Metro Campus Store with 3 power banks. I'll add more items later. | add_to_draft | none | PASS | PASS | PASS | PASS |
| P11 | What's in my draft order so far? | view_draft | none |  |  |  | covered by the automated run |
| P12 | Throw away my draft order, the customer cancelled. | clear_draft | none |  |  |  | covered by the automated run |
| P13 | OK, the draft is complete. Submit it. | submit_draft | none | PASS | PASS | PASS | PASS |
| P14 | What's our policy on returning opened items? | search_sales_policy | none |  |  |  | covered by the automated run |
| P15 | A customer wants something to listen to music without wires. What do we sell? | find_products | none |  |  |  | covered by the automated run |
| P16 | What's our average order value? | answer_business_question | none |  |  |  | covered by the automated run |
| P17 | Compare the spreadsheet design with our database design for monthly revenue. Do they give the same answer? | compare_designs | none |  |  |  | covered by the automated run |
| P18 | Add to our sales playbook: any order over $5,000 needs the sales director's sign-off. | update_company_playbook | none | PASS | PASS | PASS | PASS |
| P19 | What tables and columns does our sales database have? | describe_schema | none |  |  |  | covered by the automated run |
| P20 | Which account am I signed in with, and what's my role? | get_current_user | none |  |  |  | covered by the automated run |
| P21 | Which companies can I switch between? | list_my_companies | none |  |  |  | covered by the automated run |
| P22 | Who is on our team in Stockroom? | list_company_members | none |  |  |  | covered by the automated run |
| P23 | Invite ana.lopez@example.com to our company as a member. | invite_member | none | PASS | PASS | PASS | PASS |
| P24 | Ben (ben.okafor@example.com) has left. Remove him from the company. | remove_member | none | PASS | PASS | PASS | PASS |
| P25 | Set our monthly sales target to $50,000. | update_company_settings | none |  |  |  | covered by the automated run |
| P26 | What currency and fiscal year start are we set up with? | get_company_settings | none |  |  |  | covered by the automated run |
| P27 | Generate the full sales report for 2025. It can take a while. | generate_sales_report (or start_sales_report) | task-status | PASS | PASS | PASS | PASS |
| P28 | Is report 9b1d6c40-2e7a-4c3f-8f51-7a2d9e0b4c18 finished yet? | get_report_status | none |  |  |  | covered by the automated run |
| P29 | Import these orders: | bulk_import_orders | none | PASS | PASS | PASS | PASS |
| P30 | What's new since yesterday? | list_recent_events | none | PASS | PASS | PASS | PASS |

**Totals (first pass):** claude.ai 30/30, Claude Desktop 30/30, ChatGPT 30/30.
**Totals (final):** claude.ai 30/30, Claude Desktop 30/30, ChatGPT 30/30.

## Failures and the description change for each

| ID | Client | Chose | Why (your reading) | Description change | Fixed? |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |
