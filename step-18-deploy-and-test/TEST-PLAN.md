# Cross-client test plan

One server, three hosts. Claude and ChatGPT do not behave identically: they
differ in how they discover the server, how they render MCP Apps widgets, how
they handle a tool that needs confirmation, and how they show a long-running
task. This plan is how you find those differences **before** a customer does.

Run it against **staging** first. When it passes, promote (§5 of
[`RELEASE.md`](./RELEASE.md)) and run the short smoke pass against production.

Tick a cell only when you saw the expected result with your own eyes. A tick is
evidence for the submission; a guess is not.

Legend: ✅ works · ⚠️ works but differs (say how in the notes column) · ❌ broken (fix before release)

## 1. Connect the server

| Client | How |
| --- | --- |
| claude.ai | Settings → Connectors → **Add custom connector**, URL `https://learn-mcp-step-18-staging.taha12ok-mcp.workers.dev/mcp`, then **Connect** and sign in. |
| Claude Desktop | Settings → Connectors → **Add custom connector**, same URL, then sign in. (If the connector list is not offered in your version, use the **Code** tab as a fallback.) |
| ChatGPT | Settings → **Apps & Connectors** (formerly Plugins / developer mode) → **Create** → MCP server URL, same `/mcp` URL. ChatGPT opens a browser window for the OAuth sign-in. |

Use the **same account and company** in all three so the data you see is the
same. If you have no account yet, open `/sign-in` on the server in a browser and
create one, then seed it with `seed_my_company_data` in a client.

Check before going further:

- [ ] `/version` says `"environment":"staging"` and a version id
- [ ] Each client connects without a manual token
- [ ] Each client lists the 30 tools
- [ ] Signing out in the client and reconnecting asks for sign-in again

## 2. Tools and widgets

Ask each prompt in each client. The point is that the model picks the tool we
designed for it and the result renders, not that the wording is pretty.

| # | Prompt | Expected tool | Expected UI | claude.ai | Desktop | ChatGPT | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Show me the last 20 orders. | `list_orders` | orders-table widget | | | | |
| 2 | List customers in Texas. | `list_customers` | text/table | | | | |
| 3 | What products do we sell? | `list_products` | text/table | | | | |
| 4 | Give me a sales summary by month for 2026. | `get_sales_summary` | sales-chart widget | | | | |
| 5 | Start the year-end sales report for 2026. | `start_sales_report` | text + task id | | | | |
| 6 | What is the status of my 2026 sales report? | `get_report_status` | text | | | | |
| 7 | Approve and publish the 2026 report. | `approve_report` | confirmation first | | | | |
| 8 | Clear my draft order. | `clear_draft` | text | | | | |
| 9 | Load sample company data. | `seed_my_company_data` | text | | | | |
| 10 | Import these orders from CSV. | `bulk_import_orders` | text + import id | | | | |
| 11 | Search our return policy for opened boxes. | `search_sales_policy` | text with citation | | | | |
| 12 | Find products similar to a wireless mouse. | `find_products` | text | | | | |
| 13 | What is our discount policy for first-time customers? | `search_sales_policy` | text with citation | | | | |
| 14 | Show me what our policy documents say about shipping. | `search_sales_policy` | text with citation | | | | |
| 15 | Save this to our company playbook: review sales every Monday morning. | `update_company_playbook` | text | | | | |
| 16 | How did we do last quarter, in short? | `answer_business_question` | text | | | | |
| 17 | What were total units sold in Q1 2026? | `get_sales_summary` | sales-chart widget | | | | |
| 18 | Show orders placed in the last 7 days. | `list_orders` | orders-table widget | | | | |
| 19 | Which customers have overdue invoices? | `list_customers` | text/table | | | | |
| 20 | Top 5 products by revenue this year. | `get_sales_summary` | sales-chart widget | | | | |
| 21 | Create a draft order for customer Acme Corp. | `open_order_form` | order-form widget | | | | |
| 22 | Add 10 units of SKU-42 to my draft. | `add_to_draft` | order-form widget | | | | |
| 23 | Submit my draft order. | `submit_draft` | confirmation, then text | | | | |
| 24 | What is the credit terms policy? | `search_sales_policy` | text with citation | | | | |
| 25 | Run the sales report workflow for 2025. | `start_sales_report` | text + task id | | | | |
| 26 | Is my report ready to publish? | `get_report_status` | text | | | | |
| 27 | Show me all products in the Electronics category. | `list_products` | text/table | | | | |
| 28 | Give me a revenue breakdown by product. | `get_sales_summary` | sales-chart widget | | | | |
| 29 | Import the orders file I just uploaded. | `bulk_import_orders` | text + import id | | | | |
| 30 | What does our policy say about volume discounts over 500 units? | `search_sales_policy` | text with citation | | | | |

Widgets to look at closely (they are the part hosts render differently):

- [ ] `orders-table`: rows readable, no horizontal scroll, theme colours respected in light and dark
- [ ] `sales-chart`: bars and labels legible, zero months shown, no empty chart
- [ ] `order-form`: the form submits and the draft updates afterwards

Known host differences worth recording in the notes column:

- ChatGPT may open the widget in a side panel rather than inline.
- A client without elicitation support takes the plain two-call path for
  confirmation, so a confirmation looks like a normal reply, not a form.
- Task status (`start_sales_report` → `get_report_status`) may need a second
  message in one client and not the other.

## 3. Auth and tenant isolation

- [ ] A second account, in a **different company**, sees none of the first company's orders, customers or policies (run prompts 1, 2, 11 in both accounts)
- [ ] A tool that needs a role the caller does not have is refused with a clear message, not a stack trace
- [ ] A removed or demoted member is refused on the next call, not at the next sign-in
- [ ] Reconnecting after a long break re-runs sign-in instead of failing silently
- [ ] No client shows a token, a connection string or another company's name in an error

## 4. Operational checks

- [ ] `/mcp` answers `401` without a token, and its `www-authenticate` header points at `/.well-known/oauth-protected-resource/mcp`
- [ ] `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server/api/auth` both answer `200`
- [ ] Logs show one line per request with `tool`, `orgId`, `durationMs`, `status` and `version`
- [ ] `npm run evals` against staging passes at or above the bar in `RELEASE.md`
- [ ] Failures found in this pass are fixed, redeployed to staging and re-tested here

## 5. Evidence for the submission

Save in `step-18-deploy-and-test/`:

- `claude.png`: a production session in claude.ai (or Claude Desktop) showing a tool result or widget, with the `/version` output visible or the URL bar showing the production host
- `chatgpt.png`: the same kind of session in ChatGPT against the production server
- `TEST-PLAN.md`: this file, with the cells ticked and the notes filled in

Crop out anything private: email addresses, account ids, tokens, other people's data.
