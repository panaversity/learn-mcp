# Cross-Client Test Plan (Step 19)

**Manual** checklist. Run against a real deployed environment (staging first, then production) — **nothing here is
pre-recorded; mark pass/fail per client honestly; no fabricated screenshots**. Clients: **claude.ai**, **Claude
Desktop**, **ChatGPT**. Save evidence (text + screenshots if taken later) yourself; none is committed.

- MCP URL: `https://<host>/mcp` (staging: `learn-mcp-step-19-staging...`; production placeholder `https://mcp.learn-mcp-step-19.example.com/mcp`).
- Auth: connect via OAuth (Better Auth); sign in; pick a company; use a **staging test tenant** (no production data).
- Widgets are `ui://` MCP Apps resources; rendering varies by client. Where a client cannot render a widget, record "widget not rendered in <client>" (server still returns structured content).

## Setup per client

### claude.ai
- [ ] Settings -> Connectors -> Add custom connector -> paste `/mcp` URL -> complete OAuth -> choose company.
- [ ] `tools/list` populated; no error.

### Claude Desktop
- [ ] Add remote MCP server (`/mcp` URL) -> complete OAuth -> choose company.
- [ ] `tools/list` populated; no error. (Or Claude Code CLI `claude mcp add --transport http ...`.)

### ChatGPT
- [ ] Settings -> Connectors / Apps -> create connector -> paste `/mcp` URL -> complete OAuth -> choose company.
- [ ] `tools/list` populated; no error. Note any ChatGPT-specific widget rendering differences.

## Every tool — check in claude.ai, Claude Desktop, AND ChatGPT

For each tool: ask a natural prompt; verify correct tool chosen; verify result is tenant-scoped; verify no `orgId`/`userId` needed; verify errors are honest. (Also covered automatically choice-only by `npm run evals`; manual here.)

### Sales (Step 07/08/09)

| Tool | Prompt | Verify |
| --- | --- | --- |
| `describe_schema` | "What tables and columns can I query?" | lists schema; read-only. |
| `answer_business_question` | "How many customers do I have?" | correct tenant-scoped answer. |
| `compare_designs` | "Compare design A and B." | reasonable comparison. |
| `list_orders` | "Show my recent orders." | correct orders; **widget `ui://orders-table`** renders. |
| `get_sales_summary` | "Sales by month this year." | correct totals; **widget `ui://sales-chart`** renders. |
| `create_order` | "Create an order for C-100: 1x P-9." | order created in MY tenant; **widget `ui://order-form`**; confirm effect; no cross-tenant. |

### Company / tenancy (Step 07)

| Tool | Prompt | Verify |
| --- | --- | --- |
| `list_company_members` | "Who are my company members?" | members of MY org only; admin re-check. |
| `list_my_companies` | "Which companies am I in?" | my memberships only. |
| `get_company_settings` | "Show company settings." | my org settings; KV cache tenant-scoped. |
| `update_company_settings` | "Set timezone to UTC." | admin-only; updates my org; cache cleared. |
| `invite_member` | "Invite x@example.com." | admin-only; my org. |
| `remove_member` | "Remove member X." | admin-only; my org; authority re-check. |

### Semantic search (Step 08 pgvector)

| Tool | Prompt | Verify |
| --- | --- | --- |
| `search_sales_policy` | "What does policy say about refunds?" | my-org policy passages; correct abstention. |
| `find_products` | "Find ergonomic keyboards." | my-org products; embeddings; RLS. |
| `add_policy_document` | "Add this policy document." | admin-only; my org; embeddings created. |

### Skills (Step 10)

| Tool | Prompt | Verify |
| --- | --- | --- |
| `update_company_playbook` | "Update my refunds playbook." | my org; skill persisted; no cross-tenant. |

### Durable Object per-user state (Step 11/15)

| Tool | Prompt | Verify |
| --- | --- | --- |
| `add_to_draft` | "Add 2x P-9 to my draft." | per-user+org draft; no identity input. |
| `view_draft` | "Show my draft." | my draft only. |
| `clear_draft` | "Clear my draft." | my draft cleared. |
| `submit_draft` | "Submit my draft." | order created from my draft; per-user exact rate limit. |

### Order import — Queues (Step 12) — only if `registerOrderImportTools` is wired

These tools exist in `src/orders/order-imports.ts` but are **not registered in `src/index.ts` in this scaffold**. Test only after wiring. Queue `ORDER_IMPORT_QUEUE` + DLQ are bound in `wrangler.jsonc`.

| Tool | Prompt | Verify |
| --- | --- | --- |
| `bulk_import_orders` | CSV upload. | queued; tenant-checked; idempotent. |
| `get_import_status` | "Status of import X." | my org only; progress. |

### Step 13 Workflow + Step 15 Events

- Workflow `generate_sales_report`-style durable job (`REPORT_WORKFLOW` `GenerateSalesReport`) and Step-15 events (`order.created`, `sales.threshold_reached`, `EVENT_QUEUE`, webhooks) are **not exposed as MCP tools in this scaffold**; test triggering them via the wired tools (`create_order`, `submit_draft`, report tool if wired) and verify async effects in logs/queues, not via a client tool call.

## Every widget (MCP Apps `ui://`)

| Widget | URI | Linked tool | Verify in claude.ai / Claude Desktop / ChatGPT |
| --- | --- | --- | --- |
| OrdersTable | `ui://orders-table` | `list_orders` | renders list; correct orders; no secrets; no cross-tenant; degrades gracefully if client can't render. |
| SalesChart | `ui://sales-chart` | `get_sales_summary` | renders chart; correct data; graceful fallback. |
| OrderForm | `ui://order-form` | `create_order` | renders form; submission calls `create_order`; server re-checks tenant. |

## Auth / isolation spot checks (each client)

- [ ] Can only see MY company's data; switching company reconnects; removed member rejected; no `orgId`/`userId` input.
- [ ] Cross-tenant attempts fail (also covered by staging cross-tenant suite; see `RELEASE-CHECKLIST.md` §4).
- [ ] No secrets in outputs; honest errors; works after OAuth reconnect.

## Results table (fill manually; do not pre-fill)

| Tool / Widget | claude.ai | Claude Desktop | ChatGPT | Notes |
| --- | --- | --- | --- | --- |
| `describe_schema` | | | | |
| `answer_business_question` | | | | |
| `compare_designs` | | | | |
| `list_orders` + `ui://orders-table` | | | | |
| `get_sales_summary` + `ui://sales-chart` | | | | |
| `create_order` + `ui://order-form` | | | | |
| `list_company_members` | | | | |
| `list_my_companies` | | | | |
| `get_company_settings` | | | | |
| `update_company_settings` | | | | |
| `invite_member` | | | | |
| `remove_member` | | | | |
| `search_sales_policy` | | | | |
| `find_products` | | | | |
| `add_policy_document` | | | | |
| `update_company_playbook` | | | | |
| `add_to_draft` | | | | |
| `view_draft` | | | | |
| `clear_draft` | | | | |
| `submit_draft` | | | | |
| `bulk_import_orders` (if wired) | | | | |
| `get_import_status` (if wired) | | | | |
