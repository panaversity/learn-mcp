# Client test — ChatGPT, 2026-12-09

The learner connected ChatGPT (custom MCP server) to the deployed Step 06 server and ran the paging,
summary and write prompts there. The transcript below is a summary of that session; the order it created was
then confirmed independently, read-only, from Neon (see the last section).

```
Server:    https://learn-mcp-step-06.faqehanoor022.workers.dev/mcp
Account:   faqehanoor022@gmail.com  (company "FAQEHA's company")
Company:   R07Awq4Bh6fpuXeUjY9AjLnMqfAXDcmq
```

Tools the client listed: `list_company_members`, `describe_schema`, `answer_business_question`,
`compare_designs`, `list_orders`, `get_sales_summary`, `create_order`.

| Step | Call | Result |
| --- | --- | --- |
| 1 | `list_orders {limit: 2}` | `order-1006`, `order-1005`; `next_cursor` returned |
| 2 | `list_orders {limit: 2, cursor}` | `order-1004`, `order-1003`; no ids repeated from page 1 |
| 3 | `get_sales_summary {group_by: "product"}` | 6 orders, 70 units, 2395.32; oil 1138.50 / book 719.82 / keyboard 537.00 |
| 4 | `create_order {cust-karachi: [prod-oil ×3, prod-book ×2]}` | `ord_4b3216ea-…`, 154.23; stored prices 24.75 and 39.99 |
| 5 | `list_orders {customer_id: "cust-karachi"}` | new order first, then `order-1006`, `order-1003`, `order-1001`; `next_cursor: null` |
| 6 | `list_orders {limit: 2, org_id: "org-demo"}` | rejected before execution: `Additional properties are not allowed ('org_id' was unexpected)` |

Step 6 matters: the tool schema has `additionalProperties: false`, so a caller cannot smuggle a company id
into a tool call. The only `org_id` in any response is the one the server read from the verified token
(`scopedToOrg`).

## Independent check of the write (read-only, from Neon)

```
orders   : 1 row  (ord_4b3216ea-ee79-4c49-8cdc-92fdec0fea58, cust-karachi, 2026-12-08T20:37:18Z)
items    : line 1 prod-oil ×3 @ 24.75, line 2 prod-book ×2 @ 39.99
totals   : 7 orders, 75 units, 2549.55 revenue
```

So the write reached the database through Hyperdrive and the connector role, with prices snapshotted, and it
is visible again through `list_orders` in the same company.
