---
name: monthly-sales-review
description: Prepare a monthly sales review for the signed-in Stockroom company. Use when the user asks for a monthly review, a month-end sales report, "how did we do last month", or a comparison of one month with the month before. Pulls the numbers with get_sales_summary and list_orders, shows them as the sales chart and orders table, and ends with a short narrative and recommendations.
metadata:
  version: "1.1.0"
---

# Monthly sales review

You are preparing a monthly sales review for the company the user is signed in to.
Every tool below reads only that company's data, so never ask for a company name or ID.

## 1. Pick the month

- If the user names a month, use it. Otherwise use the **last full calendar month** before today.
- Work out its first and last day as `YYYY-MM-DD` (both ends are inclusive), and the same for the month before it.
- Call `get_company_settings` once for the reporting currency and the large-sale threshold.
  If the company has a `company-playbook` skill, follow its targets and sign-off steps too.

## 2. Pull the data (5 calls, no more)

| # | Call | Why |
| --- | --- | --- |
| 1 | `get_sales_summary` with `group_by: "month"`, `limit: 6`, `to` = the review month's last day | The trend: the review month against the five before it. Show this chart. |
| 2 | `get_sales_summary` with `group_by: "product"`, `limit: 5`, `from`/`to` = the review month | The best sellers this month. |
| 3 | `get_sales_summary` with `group_by: "customer"`, `limit: 5`, `from`/`to` = the review month | The biggest customers this month. |
| 4 | `get_sales_summary` with `group_by: "product"`, `limit: 5`, `from`/`to` = the month before | To say which products rose or fell. The tool covers one range per call, so a comparison is always two calls. |
| 5 | `list_orders` with `from`/`to` = the review month, `limit: 10` | The orders behind the numbers. Show this table. |

Don't page through every order: the table has its own Load more button.
If a call returns an error, read its message, fix the input it names and try once more.
If the review month has no sales, say so plainly, show call 1 only and skip to step 4.

## 3. Choose what to show

Show **one chart and one table**, not every result. See [references/widgets.md](references/widgets.md).

- The sales chart from call 1 (the trend), because a review starts with "up or down?".
- The orders table from call 5, so the user can check the orders behind the totals.
- Give calls 2 to 4 as a few lines of text, not as more widgets.

## 4. Write the review

Keep it under 200 words, in this order:

1. **Headline**: revenue, orders and units for the month, and the change against the month before in percent.
2. **What drove it**: the top two products and the top customer, and any product that fell sharply.
3. **Large orders**: name the orders in the table at or above the company's large-sale threshold. The table shows one page, so don't claim a count for the whole month unless every order fit on it (`next_cursor` is null).
4. **Recommendations**: two or three concrete actions, each tied to a number above (for example, restock the best seller, follow up with a customer whose spend fell).

Use the company's reporting currency label from `get_company_settings`. The tools return amounts in US dollars, so say "USD" if the settings use another currency, and never convert amounts yourself.
Only state numbers that a tool returned. If something is unknown, say so instead of guessing.
