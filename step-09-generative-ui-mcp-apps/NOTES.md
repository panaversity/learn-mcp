Live MCP server: https://learn-mcp-step-09.aqma.workers.dev/mcp

# Step 09 notes: generative UI with MCP Apps

- Widgets: React 19 bundled by Vite 8 into one self-contained HTML file each (`npm run build:widgets`, `dist/widgets/`), served as `ui://stockroom/*.html` resources with the MCP App mime type. Standard `@modelcontextprotocol/ext-apps` 2.0.4 APIs only.
- Widget size: about 450 KB each (about 126 KB gzipped), mostly React and the ext-apps library.
- Local preview without any client or database: `npm run widgets:preview` (http://localhost:5199), a stand-in host built on ext-apps' `AppBridge`.

## Which widget the model should pick

The model only sees tool names and descriptions, so each description now says which screen it shows and when to use it, and points to the other two. `answer_business_question` no longer claims every sales question.

| Widget | Tool | The user wants to… |
| --- | --- | --- |
| OrdersTable | `list_orders` | see, find or browse individual orders |
| SalesChart | `get_sales_summary` | see how sales are going, a trend, or a ranking |
| OrderForm | `open_order_form` (the form then calls `create_order`) | enter a new order |

### Test prompts

Each should produce a different widget. Try them in a fresh chat with only this connector on.

1. **Table:** "Show me our orders from the last two weeks." Expect `list_orders` with a date range, and the OrdersTable.
2. **Table, filtered:** "Which orders has Harbor Street Mart placed this year?" Expect `list_orders` with `customer`.
3. **Chart, trend:** "How have our sales been going month by month this year?" Expect `get_sales_summary` with `group_by: "month"`, and the SalesChart.
4. **Chart, ranking:** "Who are our top 5 customers by revenue?" Expect `get_sales_summary` with `group_by: "customer"`, `limit: 5`.
5. **Form, pre-filled:** "I need to put in an order for Harbor Street Mart: 10 Bluetooth Speakers and 5 HDMI Cable 2m." Expect `open_order_form` with `customer` and `items`, and the OrderForm already filled in. No order should exist until you press Create order.
6. **Form, empty:** "New order please." Expect `open_order_form` with no arguments.
7. **Not a widget:** "What is our average order value?" Expect `answer_business_question` (`average_order_value`), a text answer.

## Deploy (2026-12-02)

- Worker `learn-mcp-step-09`, version 71990f89. D1 `learn-mcp-auth-step-09` (migrated), KV `learn-mcp-step-09-config`, Hyperdrive `learn-mcp-step-09` and `learn-mcp-step-09-enterprise` (caching off, role `stockroom_app`), Neon branches `step-09` / `step-09-dev` in both projects.
- Smoke test: both `.well-known` documents answer 200, and `/mcp` without a token answers 401 with `resource_metadata`.
- 118 tests pass against `step-09-dev`, including the cross-tenant suite and the new widget tests.
- Production companies (2026-12-02): `li63y8F9jvjfa0jCKS3jrHV834BAe3ms` (Abdul Qadir Memon's company, policy set a) and `ahauP5SqaDGa32K5WX4AQbfHsMeHno8o` (Investra AI's company, policy set b), each seeded with the demo sales (`npm run db:seed:production`) and embedded with bge-m3 (`npm run embed:production`).

## Portability test checklist

Do each block in **claude.ai (web)**, **Claude Desktop** and **ChatGPT** (connector added as a custom MCP server in Plugins). Tick it per client, and write down anything that differs.

### Connect
- [ ] The connector signs in through the Stockroom pages and lists 17 tools, including `open_order_form`.
- [ ] Reconnecting after this deploy picks up the new tools (ChatGPT may need the connector refreshed or re-added before new tools and descriptions show).

### Rendering
- [ ] Prompt 1 (orders) shows the OrdersTable inside the chat, not just text.
- [ ] Prompt 3 (monthly sales) shows the SalesChart with month columns; prompt 4 (top customers) shows ranked bars.
- [ ] Prompt 5 (new order) shows the OrderForm with the customer and lines already filled in.
- [ ] The frame grows to fit the widget (no inner scrollbar beyond the table's own 420 px scroll area).
- [ ] The model's text answer still makes sense on its own next to the widget.

### Theming
- [ ] Switch the client between light and dark mode: background, text, borders and the accent colour follow, with readable contrast in both.
- [ ] Fonts match the client's (the widgets use the host's font variables where the host sends them).

### Tool callbacks (widget → host → server)
- [ ] OrdersTable **Load more** adds the next page (same filters), up to 200 rows.
- [ ] Clicking an order number puts "Tell me more about order SO-…" into the chat and the model answers it.
- [ ] SalesChart tabs switch between month, product and customer for the same dates.
- [ ] OrderForm **Create order** creates the order: the widget shows its number and total, and `list_orders` then shows it. Ask "did that order go through?": the model should know, without creating it again.
- [ ] Callbacks act as the signed-in user: in the second company (the other client's account), the form lists only that company's customers and products.

### Error states
- [ ] Ask for orders "from 2026-12-01 to 2026-01-01": the widget (or the text) shows the tool's error message, not a blank frame.
- [ ] In the OrderForm, pick the same product twice: the form explains the problem and Create order stays disabled.
- [ ] A refused order (for example a product renamed or removed meanwhile) shows the server's message inside the form, and nothing is saved.
- [ ] Ask the same questions with widgets unavailable (for example the MCP Inspector, or a client that shows no screens): the text answers still give the full data.

### Known or likely differences to watch for
- **Claude Desktop caches widget pages.** After a redeploy, fully quit Desktop (not just close the window) to see the new widget.
- **Which App calls each host supports can differ.** `updateModelContext` is optional, so the form ignores a host that refuses it. If a host doesn't support it, the model won't know about an order made in the form until it lists orders. Note it here if you see that.
- **Sandbox rules differ by host.** That's why the form uses a plain button instead of a form submit, and why nothing loads from a CDN. A blank widget usually means the host's CSP blocked something: open the widget frame's own devtools console.
- **Payload limits differ by host.** Each tool result is capped at 50 rows; each widget page is about 450 KB.
- The [extensions client matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists no per-method MCP Apps support for these clients (checked 2026-12-02), so the checklist above is the real test.

## Results

(Fill in after testing: which tool each prompt called in each client, the ticks above, and anything that differed.)
