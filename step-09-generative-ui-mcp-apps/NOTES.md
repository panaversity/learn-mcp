# Step 09: Generative UI with MCP Apps

Live `/mcp` URL: `https://learn-mcp-step-09.taha12ok-mcp.workers.dev/mcp`

Date: 1 December 2026

## What this step adds

Tools that return text now also return a screen. Three of them declare a UI
resource, and those resources serve React pages that Claude and ChatGPT render in
a sandboxed iframe inside the chat.

- `widgets/orders-table.tsx`, `widgets/sales-chart.tsx`, `widgets/order-form.tsx`: the three screens, as React components.
- `widgets/_shared.tsx`: one hook, `useWidget`, around the standard `App` class from `@modelcontextprotocol/ext-apps`. It connects to the host, keeps the latest tool result, follows the host's light/dark theme, and exposes `app` so a widget can call a tool back or post a message into the conversation.
- `widgets/widgets.css`: one stylesheet, inlined into every page. Colours come from the host's CSS variables with plain fallbacks, and the page paints no background so it blends into the host's card.
- `scripts/build-widgets.mjs` (`npm run build:widgets`): esbuild bundles each widget into **one self-contained HTML file** in `widgets/dist/`. This is not optional polish: the iframe's content security policy blocks scripts from other origins, so React cannot come from a CDN. The page has to arrive with its JavaScript inside it.
- `src/widgets.ts`: registers the three pages as `ui://` resources with the MCP Apps mime type `text/html;profile=mcp-app`. That mime type is what tells a host to render the page instead of printing it.
- `src/assets.d.ts`: tells TypeScript that `import page from "*.html"` is a string. Wrangler imports the pages as text through the `rules` entry in `wrangler.jsonc`.
- `test/widgets.test.ts`: the step 09 checks, through the real Worker handler.

## How a tool gets a screen

Two separate registrations, and the tool itself is unchanged apart from one field:

```ts
server.registerTool("list_orders", {
  // …
  _meta: { ui: { resourceUri: WIDGET_URIS.orders } },   // “this result has a screen”
}, handler);

server.registerResource("stockroom-orders-table", WIDGET_URIS.orders, {
  mimeType: "text/html;profile=mcp-app",               // “render this one”
}, async (uri) => ({ contents: [{ uri: uri.href, mimeType, text: page }] }));
```

The model still receives the markdown table in the tool's text content. A host
without MCP Apps support simply ignores `_meta.ui` and shows that text, so the
same server works everywhere: the widget is an addition, not a replacement.

## Tools

From step 8: `describe_schema`, `list_orders`, `list_customers`, `list_products`,
`get_sales_summary`, `create_order`, `answer_business_question`,
`compare_designs`, `seed_my_company_data`, `list_company_members`,
`search_sales_policy`, `find_products`, `add_policy_document`,
`load_demo_policies`.

Added in step 9:

| Tool | Screen | What it does |
| --- | --- | --- |
| `open_order_form` | New order form (`ui://widgets/order-form.html`) | Reads this company's customers and catalogue and opens a form. It saves nothing. When a person presses **Save order**, the widget calls `create_order` through the host. |

Two existing tools gained a screen, with no change to their input or output:

| Tool | Screen |
| --- | --- |
| `list_orders` | Orders table (`ui://widgets/orders-table.html`) |
| `get_sales_summary` | Sales chart (`ui://widgets/sales-chart.html`) |

The form is the interesting one: a widget cannot reach the database. Pressing
Save calls `create_order` back through the host with the same token, so the write
runs in the same place, with the same company lookup and the same row-level
security as a call the model made itself. The widget never sees a company id, and
there is no company or user input on any tool.

## How I ran it

```bash
# Neon console: branch `step-09` from `step-08`.
npm install
npx wrangler d1 create learn-mcp-step-09-auth            # paste database_id into wrangler.jsonc
npx wrangler hyperdrive create stockroom-step-09 --connection-string="<pooled, production branch>"
npx wrangler hyperdrive update <id> --caching-disabled
npx wrangler secret put BETTER_AUTH_SECRET
npm run db:migrate          # 0001 → 0004 on the new branch
npm run db:migrate:local    # local D1 for auth
npm run build:widgets       # also runs inside dev, test, typecheck and deploy
npm run deploy
```

`npx wrangler d1 migrations apply learn-mcp-step-09-auth --remote` if the deployed
D1 is new, otherwise sign-in has no tables (the step 07 trap).

## How I tested it

- `npm run typecheck` — `wrangler types` then `tsc`, clean.
- `npm test` — **56 tests pass** (7 files). The new `test/widgets.test.ts` checks, through the real `/mcp` handler:
  - each page is listed and served with `text/html;profile=mcp-app`, the mime type a host needs to render it as an app;
  - each page is self-contained: it has `#root`, no `<script src>`, no CDN import and no external stylesheet, which is what the sandbox allows;
  - `list_orders`, `get_sales_summary` and `open_order_form` each point at a resource that exists;
  - the order form contains no `window.openai` or other client-specific API, and its Save path is `create_order`;
  - `open_order_form` runs both queries with the caller's company as `$1`, takes no ids as input, and only reads (`select`), so opening the form writes nothing.
- `npx wrangler deploy --dry-run` — builds and bundles, **1.4 MiB gzipped** for the whole Worker including all three pages. Each page is about 213 KB gzipped because React and the MCP Apps SDK travel inside it; that is the price of a sandbox that blocks the network, and it is well inside the Workers limit.
- All 14 step 08 tests still pass unchanged (`retrieval`, `tenant isolation`, `roles`, `auth`, `schema`), so adding screens broke no tool.
- Manual client test: see `claude.png` and `chatgpt.png` in this folder.

## Decisions worth remembering

- **Text first, screen second.** Every widget tool still returns a text table. The model reasons from the text, and any host without MCP Apps still works. A widget that replaced the text would be a screen no other client can use.
- **One widget per tool.** The table, the chart and the form are three focused pages, not one page that guesses. The tool description says what the screen is for, because that description is all the model sees when it decides.
- **The build step is not optional.** The iframe's CSP blocks other origins, so React cannot be fetched at run time. Bundling each page with esbuild is what makes it render at all; a CDN import renders a blank rectangle with no error in the main console.
- **One hook, standard APIs.** `useWidget` wraps the `App` class from `@modelcontextprotocol/ext-apps`; there is nothing Claude-specific or ChatGPT-specific in the pages. The same file runs in both.
- **The form writes through a tool, not around it.** `app.callServerTool({ name: "create_order" })` goes back through the host to the server, so tenancy, validation and the transaction are the same as for a model call. The widget never holds a token or a company id.
- **No data in the page at build time.** Each page is static HTML/JS; the numbers arrive with the tool result and are replaced on every call.
- **Host theming over hard-coded colours.** The CSS reads the host's `--color-*` variables and only falls back to fixed colours, so the page looks native in light and dark and does not flash a white block inside a dark chat.

## Prompts that work in both clients

1. "Show me my latest orders." → the **orders table**.
2. "How did sales go month by month?" → the **sales chart**.
3. "I want to place an order for a customer." → the **new order form**; pick a customer and products, press **Save order**, and the confirmation appears in the chat.
4. "Which products earn the most this year?" → the chart, grouped by product.
5. If a client shows no screen at all, the answer is still the text table — that is the fallback working, not a failure. Claude Desktop caches UI resources: fully quit and relaunch after a redeploy to fetch a changed page.
