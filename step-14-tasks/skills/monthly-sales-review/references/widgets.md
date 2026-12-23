# Choosing a widget for the review

Stockroom's tools show their results as widgets in apps that display them (Claude, ChatGPT), and as text everywhere else. The text and the widget carry the same numbers, so the review reads the same either way.

| The question | Tool | Widget |
| --- | --- | --- |
| Is the month up or down? What is the trend? | `get_sales_summary`, `group_by: "month"` | Sales chart (the user can switch it to products or customers) |
| Which products or customers led the month? | `get_sales_summary`, `group_by: "product"` or `"customer"` | Sales chart, but give it as text in a review so only one chart shows |
| Which orders make up the month? | `list_orders` with the month's dates | Orders table, with its own Load more button |
| The user wants to enter an order after the review | `open_order_form` | Order form (the user submits it; never create the order yourself) |

Rules of thumb:

- One chart and one table per review. More widgets push the narrative off the screen.
- Show the chart first, then the narrative, then the table.
- Never put numbers in the narrative that the widgets don't show or the tools didn't return.
