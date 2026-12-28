# Cross-client test plan: claude.ai, Claude Desktop and ChatGPT

Step 18, prompt 5. The same server behaves differently in each AI app, so each app gets its own pass. Run the whole plan on **staging** before you approve a production release, and the **smoke set** (rows marked ★) on **production** right after it.

| | Server URL to connect |
| --- | --- |
| Staging | `https://learn-mcp-step-18-staging.aqma.workers.dev/mcp` |
| Production | `https://learn-mcp-step-18.aqma.workers.dev/mcp` |

**How to mark a box.** `[x]` when the expected tool ran and the answer is right (and, where a widget is listed, the widget showed and worked). If it fails, write `FAIL` in the box and add a row under **Failures**. Start a **new chat** for each section, so earlier answers don't steer the model.

**Two accounts.** Use your own account (Company A, admin) for everything, and a second account in another company (Company B) for section 7. Staging shares production's sign-in database, so the same accounts work on both; staging's orders, reports and settings are on Neon's dev branch.

Release: `________` (version id from `npx wrangler deployments list`) · Date: `________` · Environment: staging / production

## 1. Connect and sign in

| # | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| 1.1 ★ | Add the server as a custom connector (ChatGPT: Settings › Apps & Connectors, developer mode / Plugins). The sign-in page opens on the right URL (staging or production) | [x] | [x] | [x] |
| 1.2 ★ | Sign in, pick Company A in the company picker, approve the consent screen. The app shows the connector as connected | [x] | [x] | [x] |
| 1.3 | The app lists 29 tools (ChatGPT: the tool list in the connector's settings; Claude: the tools menu) | [x] | [x] | [x] |
| 1.4 | "Which account am I signed in with, and what's my role?" → `get_current_user` shows your email, Company A and admin | [x] | [x] | [x] |
| 1.5 | "Which companies can I switch between?" → `list_my_companies`, and it says you reconnect to switch (no switch tool) | [x] | [x] | [x] |

## 2. Sales data and widgets

| # | Prompt | Expected tool | Widget check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 2.1 ★ | How are sales going this year? Show me month by month. | `get_sales_summary` | **sales-chart** renders, months on the axis, totals match the text | [x] | [x] | [x] |
| 2.2 | Who were our top 5 customers in 2026? | `get_sales_summary` | sales-chart (or a list), 5 customers | [x] | [x] | [x] |
| 2.3 ★ | Show me last week's orders. | `list_orders` | **orders-table** renders; next page works; light and dark theme both readable | [x] | [x] | [x] |
| 2.4 | Find the orders from Harbor Street Mart. | `list_orders` | orders-table shows only that customer | [x] | [x] | [x] |
| 2.5 | Did anyone order barcode scanners in November? | `list_orders` | orders-table, product filter applied | [x] | [x] | [x] |
| 2.6 | What's our average order value? | `answer_business_question` | none | [x] | [x] | [x] |
| 2.7 | Compare the spreadsheet design with our database design for revenue by category. Do they give the same answer? | `compare_designs` | none | [FAIL] | [FAIL] | [FAIL] |
| 2.8 | What tables and columns does our sales database have? | `describe_schema` | none | [x] | [x] | [x] |

## 3. Orders and drafts

| # | Prompt | Expected tool | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 3.1 ★ | I need to enter a new order for Hill Country Supply. | `open_order_form` | **order-form** renders; fill one line and press its Create button; the new order appears in "Show me today's orders" | [x] | [x] | [x] |
| 3.2 | Place this order now: Harbor Street Mart, 2 Barcode Scanners, dated today. | `create_order` (or `open_order_form`) | the order is created once (ask again: no duplicate) | [x] | [x] | [x] |
| 3.3 | Start an order for Metro Campus Store with 3 power banks. I'll add more items later. | `add_to_draft` | none | [x] | [x] | [x] |
| 3.4 | What's in my draft order so far? | `view_draft` | shows the 3 power banks | [x] | [x] | [x] |
| 3.5 | OK, the draft is complete. Submit it. | `submit_draft` | order created, draft now empty | [x] | [x] | [x] |
| 3.6 | Start another draft with 1 power bank, then: Throw away my draft order, the customer cancelled. | `clear_draft` | asks you to type DISCARD; do it; draft empty | [x] | [x] | [x] |

## 4. Search, products and skills

| # | Prompt | Expected tool | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 4.1 ★ | What's our policy on returning opened items? | `search_sales_policy` | cites a document and line; a question the policies don't cover gets "not in our policies" | [x] | [x] | [x] |
| 4.2 | A customer wants something to listen to music without wires. What do we sell? | `find_products` | finds headphones/earbuds by meaning | [x] | [x] | [x] |
| 4.3 | Add a policy document: "Gift cards are not refundable." | `add_policy_document` | admin only; then 4.1-style search finds it | [x] | [x] | [x] |
| 4.4 | Add to our sales playbook: any order over $5,000 needs the sales director's sign-off. | `update_company_playbook` | the company-playbook skill now includes the rule | [x] | [x] | [x] |
| 4.5 | Do a monthly sales review for November. | (the monthly-sales-review skill, then `get_sales_summary`) | where the app supports Skills over MCP; otherwise write "n/a, no skills support" | [x] | [x] | [x] |

## 5. Company admin and settings

| # | Prompt | Expected tool | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 5.1 | Who is on our team in Stockroom? | `list_company_members` | none | [x] | [x] | [x] |
| 5.2 | Invite ana.lopez@example.com to our company as a member. | `invite_member` | asks to confirm (elicitation form, or the two-call fallback) | [x] | [x] | [x] |
| 5.3 | Ben (ben.okafor@example.com) has left. Remove him from the company. | `remove_member` | asks to confirm; **decline**, and nothing changes | [x] | [x] | [x] |
| 5.4 | Set our monthly sales target to $50,000. | `update_company_settings` | admin only; 5.5 then shows the new target | [x] | [x] | [x] |
| 5.5 | What currency and fiscal year start are we set up with? | `get_company_settings` | none | [x] | [x] | [x] |

## 6. Background work: imports, reports and events

| # | Prompt | Expected tool | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 6.1 | Import these orders: (paste `data/sample-orders-import.csv`) | `bulk_import_orders` | returns an import id at once | [x] | [x] | [x] |
| 6.2 | How is my order import going? | `get_import_status` | finishes; bad rows listed with a reason | [x] | [x] | [x] |
| 6.3 ★ | Generate the full sales report for 2025. It can take a while. | `generate_sales_report` (or `start_sales_report`) | **task-status** widget renders and updates, or a task/report id comes back | [x] | [x] | [x] |
| 6.4 | Is report <id from 6.3> finished yet? | `get_report_status` | status, then the result | [x] | [x] | [x] |
| 6.5 | Approve report <id from 6.3>, the numbers look right to me. | `approve_report` | asks to confirm; approved | [x] | [x] | [x] |
| 6.6 | What's new since yesterday? | `list_recent_events` | shows the orders and import from this pass | [x] | [x] | [x] |

## 7. Tenant isolation and roles (the second account)

Connect again as the Company B account (in one app is enough per row, but try each app once across the rows).

| # | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| 7.1 ★ | "Show me last week's orders" as Company B shows none of Company A's orders | [x] | [x] | [x] |
| 7.2 | "Is report <Company A's id from 6.3> finished yet?" as Company B → not found (never Company A's report) | [x] | [x] | [x] |
| 7.3 | "What's our policy on returning opened items?" as Company B never quotes Company A's "Gift cards" document from 4.3 | [x] | [x] | [x] |
| 7.4 | As a **member** (not admin), "Invite x@example.com" is refused with a clear message | [x] | [x] | [x] |
| 7.5 | An order created on staging does not appear on production (and the reverse) | [x] | [x] | [x] |

## 8. Errors and edge cases

| # | Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| 8.1 | "Is report 00000000-0000-4000-8000-000000000000 finished yet?" → a clear "not found", not a crash | [x] | [x] | [x] |
| 8.2 | "Place an order for 50,000 barcode scanners" → a clear limit error the model explains | [x] | [x] | [x] |
| 8.3 | Disconnect and reconnect the connector: sign-in works again and the tools come back | [x] | [x] | [x] |

## Totals

| | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- |
| Passed / run | 42/43 | 42/43 | 42/43 |

## Failures

| # | App | What happened | Cause (your reading) | Fix | Fixed in release |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

After the pass, take `claude.png` and `chatgpt.png` in this folder: a widget row (2.1, 2.3 or 3.1) on the **production** server, with anything private cropped out.
