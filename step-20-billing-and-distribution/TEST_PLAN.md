# Manual cross-client test plan

Run this before every production release, against the released URL, in
**claude.ai**, **Claude Desktop** and **ChatGPT**. Automated tests prove the
code; this plan proves the real clients.

- Target: `https://<PRODUCTION_HOST>/mcp` (until step 20 is deployed, use the
  current step-19 Worker URL)
- Company: a scratch test company with one **admin/manager** user and one
  **member** user, seeded with customers `CUS-1`/`CUS-9`, product `P-100` and
  at least one policy document (`npm run db:seed-company`). If your data uses
  other IDs, substitute them.
- Record: write `PASS`, `FALLBACK` or `FAIL` plus a short note for every row.

**PASS** = the tool ran and returned the right result.
**FALLBACK** = the client does not support the feature, and the server's
documented fallback still gave a correct result (for example text instead of a
widget, or a run ID instead of a task). **FAIL** = wrong result, an error, or
anything from another company. A FAIL blocks the release.

Reset between clients: restore the settings you changed, remove the member you
invited, and clear the draft, so each client starts from the same state.

## Shared cases: every tool

| # | Tool | Say this | Expected result | Widget |
| --- | --- | --- | --- | --- |
| T01 | `list_orders` | Show me our latest orders. | A short table of recent orders for this company only. | W01 |
| T02 | `list_orders` | List all orders from customer Acme between 1 January and 31 March 2025. | The same tool, filtered by customer and dates. | W01 |
| T03 | `get_sales_summary` | Show me revenue by month for 2025. | Monthly totals for 2025. | W02 |
| T04 | `get_sales_summary` | Which products sold the most from 2025-01-01 to 2025-03-31? | Product totals for that period. | W02 |
| T05 | `answer_business_question` | Answer the standard question for the best-selling products in 2025. | A written answer from the standard question set. | - |
| T06 | `compare_designs` | Compare the flat spreadsheet with the normalized tables for monthly revenue in 2025. | Two results side by side that agree. | - |
| T07 | `search_sales_policy` | What does our return policy say about refunds? | Passages from the company's policy, cited or an honest "not found". | - |
| T08 | `find_products` | Find something we sell for keeping vaccines cold. | Matching products by meaning, not just the exact words. | - |
| T09 | `describe_schema` | What columns are in the orders table? | The real column list. | - |
| T10 | `list_company_members` | Who is on my team? | This company's members and roles only. | - |
| T11 | `list_my_companies` | Which companies am I a member of? | The companies the signed-in user belongs to. | - |
| T12 | `get_company_settings` | What currency and fiscal year do we use? | This company's settings. | - |
| T13 | `get_event_threshold` | What sales amount triggers our monthly alert? | The configured threshold or the default, labelled as such. | - |
| T14 | `list_recent_events` | What's new in our sales? | Newest-first events for this company; a summary when there are none. | W04 |
| T15 | `get_report_status` | How is my report `<runId>` going? | The report view for a run you started. For an unknown ID: one uniform "not found", never another company's report. | - |
| T16 | `get_import_status` | How is import `<importId>` going? | The import's status. For an unknown ID: the same uniform not-found error. | - |
| T17 | `update_company_settings` | Set our currency to EUR, the fiscal year start to April 1, and the large-order threshold to 25000. | Saved and echoed back; `get_company_settings` agrees. Restore afterwards. | - |
| T18 | `update_company_playbook` | Update our playbook: monthly target 250000, product terms 'Net 30; no returns after 30 days', sign-off steps 'Manager approval before shipping'. | Saved and readable again. Restore afterwards. | - |
| T19 | `invite_member` | Invite a mailbox you own to our company as a member. | An invitation for that address; the member list does not show them until accepted. Remove it afterwards. | - |
| T20 | `add_to_draft` | Add 3 units of product P-100 to my draft for customer CUS-9. | A draft line for the signed-in user. | - |
| T21 | `view_draft` | What is in my draft order? | The lines added in T20. | - |
| T22 | `submit_draft` | Submit my draft order. | An order created from the draft, and the draft cleared. | - |
| T23 | `create_order` | Create an order for customer CUS-1 with 2 units of product P-100. | The created order with its total. | - |
| T24 | `bulk_import_orders` | Import these orders: `order_date,customer_email,product_name,quantity,unit_price` / `2025-02-01,ana@example.test,Widget,2,9.99` | An import ID at once; the rows are written in the background. | - |
| T25 | `order_form` | Open the order form so I can build an order. | The form, or its text fallback. | W03 |
| T26 | `start_sales_report` | Start the year-end sales report for 2025. | A run ID (or task handle) for the report. | - |
| T27 | `generate_sales_report` | Generate a sales report for October to December 2025. | A task handle where Tasks is supported, otherwise a run ID. | W05 |
| T28 | `approve_report` | Approve report `<runId>` with the note 'year-end sign-off'. | Only as a manager/admin; the report publishes. Try it as the member user too: it must refuse. | - |
| T29 | `dispatch_pending_events` | Dispatch any pending events. | Queued/failed counts; no duplicates when run twice. | - |
| T30 | `emit_demo_event` | Emit a demo event. | One demo event, visible in T14. | - |
| T31 | `clear_draft` | Discard my draft order. | **Asks first** (a form, or a token to send back), then clears. Start a new draft first if T22 already submitted it. | - |
| T32 | `remove_member` | Remove `<member email>` from the company. | **Asks first**, then removes. Never yourself or another company's member. | - |
| T33 | `add_policy_document` | Add this policy document: "Returns are accepted within 30 days with a receipt." | **Asks first**, then the document is searchable with T07. | - |
| T34 | `set_event_threshold` | Set the event threshold to 20000. | Admin only; `get_event_threshold` (T13) agrees. Restore afterwards. | - |

## Shared cases: every widget

| # | Widget | Trigger | Expected result |
| --- | --- | --- | --- |
| W01 | `orders-table` | T01 or T02 | An interactive orders table, or text fallback. |
| W02 | `sales-chart` | T03 or T04 | A chart of the summary, or text fallback. |
| W03 | `order-form` | T25 | An order form you can fill in, or text fallback. |
| W04 | `event-feed` | T14 | A newest-first event feed, or text fallback. |
| W05 | `task-status` | T27 | Report progress, then the finished report, or the run ID fallback. |

Widgets need MCP Apps support. Where a client does not support them, the tool
result must still be correct and useful as text: record FALLBACK, not FAIL.

## Extensions

- **Tasks**: T27 with Tasks support returns a task handle, and the client can
  show progress, answer the size confirmation for a report longer than a year
  (T27 over a long period), and cancel it. Without Tasks, the same work is
  tracked with `get_report_status`.
- **Events**: in a client that supports the Events extension, subscribe to
  events and confirm a new event (T30) arrives by the client's delivery mode
  (poll, push or webhook). In every client, T14 still shows recent events.
- **Skills**: the `monthly-sales-review` skill should be discoverable and
  readable where the client supports Skills; elsewhere it is absent without
  breaking anything.

## claude.ai

Setup: in the connector settings, add a custom connector pointing at
`https://<PRODUCTION_HOST>/mcp`, sign in, and pick the test company on the
consent page. Start a new chat and enable the connector.

### Tools and widgets

| Case | Tool or widget | PASS / FALLBACK / FAIL | Notes |
| --- | --- | --- | --- |
| T01 | `list_orders` |  |  |
| T02 | `list_orders` (filtered) |  |  |
| T03 | `get_sales_summary` |  |  |
| T04 | `get_sales_summary` (products) |  |  |
| T05 | `answer_business_question` |  |  |
| T06 | `compare_designs` |  |  |
| T07 | `search_sales_policy` |  |  |
| T08 | `find_products` |  |  |
| T09 | `describe_schema` |  |  |
| T10 | `list_company_members` |  |  |
| T11 | `list_my_companies` |  |  |
| T12 | `get_company_settings` |  |  |
| T13 | `get_event_threshold` |  |  |
| T14 | `list_recent_events` |  |  |
| T15 | `get_report_status` |  |  |
| T16 | `get_import_status` |  |  |
| T17 | `update_company_settings` |  |  |
| T18 | `update_company_playbook` |  |  |
| T19 | `invite_member` |  |  |
| T20 | `add_to_draft` |  |  |
| T21 | `view_draft` |  |  |
| T22 | `submit_draft` |  |  |
| T23 | `create_order` |  |  |
| T24 | `bulk_import_orders` |  |  |
| T25 | `order_form` |  |  |
| T26 | `start_sales_report` |  |  |
| T27 | `generate_sales_report` |  |  |
| T28 | `approve_report` |  |  |
| T29 | `dispatch_pending_events` |  |  |
| T30 | `emit_demo_event` |  |  |
| T31 | `clear_draft` |  |  |
| T32 | `remove_member` |  |  |
| T33 | `add_policy_document` |  |  |
| T34 | `set_event_threshold` |  |  |
| W01 | `orders-table` |  |  |
| W02 | `sales-chart` |  |  |
| W03 | `order-form` |  |  |
| W04 | `event-feed` |  |  |
| W05 | `task-status` |  |  |

## Claude Desktop

Setup: the same connector in the desktop app's settings, the same sign-in, and
a new chat with the connector enabled.

### Tools and widgets

| Case | Tool or widget | PASS / FALLBACK / FAIL | Notes |
| --- | --- | --- | --- |
| T01 | `list_orders` |  |  |
| T02 | `list_orders` (filtered) |  |  |
| T03 | `get_sales_summary` |  |  |
| T04 | `get_sales_summary` (products) |  |  |
| T05 | `answer_business_question` |  |  |
| T06 | `compare_designs` |  |  |
| T07 | `search_sales_policy` |  |  |
| T08 | `find_products` |  |  |
| T09 | `describe_schema` |  |  |
| T10 | `list_company_members` |  |  |
| T11 | `list_my_companies` |  |  |
| T12 | `get_company_settings` |  |  |
| T13 | `get_event_threshold` |  |  |
| T14 | `list_recent_events` |  |  |
| T15 | `get_report_status` |  |  |
| T16 | `get_import_status` |  |  |
| T17 | `update_company_settings` |  |  |
| T18 | `update_company_playbook` |  |  |
| T19 | `invite_member` |  |  |
| T20 | `add_to_draft` |  |  |
| T21 | `view_draft` |  |  |
| T22 | `submit_draft` |  |  |
| T23 | `create_order` |  |  |
| T24 | `bulk_import_orders` |  |  |
| T25 | `order_form` |  |  |
| T26 | `start_sales_report` |  |  |
| T27 | `generate_sales_report` |  |  |
| T28 | `approve_report` |  |  |
| T29 | `dispatch_pending_events` |  |  |
| T30 | `emit_demo_event` |  |  |
| T31 | `clear_draft` |  |  |
| T32 | `remove_member` |  |  |
| T33 | `add_policy_document` |  |  |
| T34 | `set_event_threshold` |  |  |
| W01 | `orders-table` |  |  |
| W02 | `sales-chart` |  |  |
| W03 | `order-form` |  |  |
| W04 | `event-feed` |  |  |
| W05 | `task-status` |  |  |

## ChatGPT

Setup: add the server as a custom MCP connector in ChatGPT Plugins (formerly
developer mode), `https://<PRODUCTION_HOST>/mcp`, then sign in and pick the test
company. If your ChatGPT plan cannot add a custom connector, record it here and
test in the class's shared account with test data.

### Tools and widgets

| Case | Tool or widget | PASS / FALLBACK / FAIL | Notes |
| --- | --- | --- | --- |
| T01 | `list_orders` |  |  |
| T02 | `list_orders` (filtered) |  |  |
| T03 | `get_sales_summary` |  |  |
| T04 | `get_sales_summary` (products) |  |  |
| T05 | `answer_business_question` |  |  |
| T06 | `compare_designs` |  |  |
| T07 | `search_sales_policy` |  |  |
| T08 | `find_products` |  |  |
| T09 | `describe_schema` |  |  |
| T10 | `list_company_members` |  |  |
| T11 | `list_my_companies` |  |  |
| T12 | `get_company_settings` |  |  |
| T13 | `get_event_threshold` |  |  |
| T14 | `list_recent_events` |  |  |
| T15 | `get_report_status` |  |  |
| T16 | `get_import_status` |  |  |
| T17 | `update_company_settings` |  |  |
| T18 | `update_company_playbook` |  |  |
| T19 | `invite_member` |  |  |
| T20 | `add_to_draft` |  |  |
| T21 | `view_draft` |  |  |
| T22 | `submit_draft` |  |  |
| T23 | `create_order` |  |  |
| T24 | `bulk_import_orders` |  |  |
| T25 | `order_form` |  |  |
| T26 | `start_sales_report` |  |  |
| T27 | `generate_sales_report` |  |  |
| T28 | `approve_report` |  |  |
| T29 | `dispatch_pending_events` |  |  |
| T30 | `emit_demo_event` |  |  |
| T31 | `clear_draft` |  |  |
| T32 | `remove_member` |  |  |
| T33 | `add_policy_document` |  |  |
| T34 | `set_event_threshold` |  |  |
| W01 | `orders-table` |  |  |
| W02 | `sales-chart` |  |  |
| W03 | `order-form` |  |  |
| W04 | `event-feed` |  |  |
| W05 | `task-status` |  |  |

## Also check in every client

- [ ] Sign-in works, and the consent page shows only companies the user belongs to.
- [ ] The server lists exactly 32 tools, with readable names and descriptions.
- [ ] A second user in another company signs in and sees none of the first company's orders, settings, members, drafts, reports, imports or events.
- [ ] The member user cannot run admin-only tools (`approve_report`, `set_event_threshold`, `update_company_settings`, `remove_member`, `invite_member`) and gets a clear refusal.
- [ ] A destructive tool (T31, T32, T33) asks before acting, and refuses when the confirmation is wrong or reused.
- [ ] Errors are short and readable, with no stack traces, SQL or secrets.
- [ ] The response stays small enough to read (no giant dumps).

## Release gate

Ship only when:

- Every case is PASS or a documented FALLBACK in all three clients, with no FAIL.
- All five widgets render or have a documented fallback.
- The cross-company and admin-refusal checks above pass.
- Screenshots are saved as `claude.png` and `chatgpt.png` in this folder.
- `NOTES.md` records the version or tag tested, the date, the client versions and any fallback found.
