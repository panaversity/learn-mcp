# Step 9 notes — generative UI with MCP Apps

## What this step does

Step 8's server, now with a face: `list_orders` and `get_sales_summary`
render as an interactive table and bar chart instead of plain text, and
a new `new_order_form`/OrderForm widget lets the user create an order
without the model having to extract every field from the conversation.

## Architecture decisions

- **Standard `@modelcontextprotocol/ext-apps` APIs only** - `registerAppTool`/
  `registerAppResource` from `/server`, `useApp`/`useHostStyles` from
  `/react`. Nothing Claude-specific or ChatGPT-specific, so the same
  server works in both (per `AGENTS.md`'s portability rule).
- **`registerAppTool` is a drop-in replacement for `server.registerTool`**,
  confirmed by reading the real package (`@modelcontextprotocol/ext-apps`
  2.0.4): its peer dependency is `@modelcontextprotocol/server@^2.0.0` -
  exactly the package this course already uses, not the generic
  `@modelcontextprotocol/sdk` the vendored skill's examples show. `list_orders`
  and `get_sales_summary` only needed `_meta: { ui: { resourceUri } } }`
  added to their existing config - the model sees the exact same tool,
  the exact same result; only a client that implements MCP Apps notices
  the widget at all.
- **Widgets are bundled with esbuild, not the skill's "rewrite the
  export statement" trick.** The skill's `iframe-sandbox.md` shows a
  string-replace hack for inlining the pre-built `app-with-deps`
  browser bundle into a hand-written HTML file, for projects with no
  bundler in the loop. This project already builds through esbuild
  (via Wrangler), so `scripts/build-widgets.ts` just bundles each
  widget's own entry (`widgets/*.tsx`) with `esbuild --bundle`, pulling
  React, ReactDOM, `@modelcontextprotocol/ext-apps/react` and `zod/v4`
  straight from `node_modules` - confirmed empirically (a smoke-test
  build) that this produces a single IIFE with zero external imports,
  the same end result as the skill's trick, through esbuild's ordinary
  module resolution instead of string manipulation.
- **Each widget is ~870KB unminified-then-minified down to ~210KB
  gzipped**, because every widget is a fully independent HTML document
  (no shared chunk across iframes - they're separate sandboxed
  documents) carrying its own copy of React, ReactDOM and the ext-apps
  runtime. Three widgets add roughly 2.6MB to the Worker's own bundle;
  confirmed with `wrangler deploy --dry-run` that the whole Worker
  still comes to 1.46MB gzipped total - comfortably inside Workers'
  upload limit.
- **`ontoolresult` reads `structuredContent`, never `content[0].text`.**
  The skill's own scaffold example parses the text content as JSON,
  which only works because its example tool's text content *is* JSON.
  This course's tools return a human-readable summary as text and the
  real typed result as `structuredContent` - reading `structuredContent`
  directly is both correct and simpler, and was confirmed against the
  real `McpUiToolResultNotification` type (`params: CallToolResult`,
  which already carries both fields).
- **OrderForm doesn't carry any company data of its own.** `new_order_form`
  returns only today's date (so the form can prefill it) - the widget's
  only company-scoped action is calling `create_order` via
  `app.callServerTool`, and `create_order` re-checks the caller's
  company itself (`getTenantContext()`, never a tool or widget
  argument) on every call, the same guarantee every other tool in this
  server already has. A widget calling a tool back through the host
  can't bypass that check - it's not a separate code path.
- **`npm run build:widgets`, run before `dev`/`test`/`deploy`** (per
  `AGENTS.md`'s requirement that steps from 9 on provide this script).
  Generated output lives in `src/generated/widgets/` - gitignored
  (added `generated/` to the repo's own `.gitignore`), the same way
  `dist/` already is, since it's reproducible from `widgets/*.tsx` and
  would just be noise to commit.

## What's a widget, and what's a plain tool, and why

- `list_orders`/`get_sales_summary` were already exactly the "display
  widget" case the skill's own decision table names (`output is spatial
  or visual`) - a table and a bar chart are genuinely easier to read
  than a wall of JSON, and neither tool's own data or access logic
  needed to change at all.
- `create_order` itself stays a plain tool, not a widget - the model
  can still call it directly from a normal conversation ("create an
  order for Priya Nair, two Desk Lamps") without opening a form at all.
  `new_order_form` is the *separate*, additional way in for a user who'd
  rather fill in a form - exactly the skill's "two separate registrations"
  pattern (`show-cart`/`update-quantity` in its own example), not a
  replacement for the plain-text path.
- `search_sales_policy`, `find_products` and `add_policy_document`
  (step 8) stay plain tools. None of them fit the skill's own "when a
  widget beats text" table - a cited passage or a short product list is
  already plain text at its clearest, and elicitation would be
  overkill too.

## Testing prompts (model picks the right widget)

- "Show me my recent orders" -> `list_orders` -> OrdersTable
- "How's revenue trending by month?" -> `get_sales_summary` -> SalesChart
- "I want to place a new order" -> `new_order_form` -> OrderForm
- "Create an order for [customer] buying 2 [product]" -> `create_order`
  directly, no widget (the user already stated everything)

## Sandbox limitations (same pattern as every step since 5)

- `npm test`'s database-backed suites still fail here with "Connection
  terminated unexpectedly" (raw Postgres TCP blocked) - the widget-
  touching tools (`list_orders`, `get_sales_summary`) aren't covered by
  a dedicated test beyond what step 7/8 already proved for their
  underlying tenant isolation; the widgets themselves render whatever
  `structuredContent` they're given, so there's no new tenant-isolation
  surface to test here - the isolation guarantee is already provided by
  `forTenant`/row-level security underneath, unchanged by this step.
- Hit Neon's free-plan 10-branch limit creating this step's branch, so
  there's no separate `step-09-dev` branch this time - this sandbox's
  own testing uses the `step-09` branch directly (every test cleans up
  its own org-scoped data afterward).

## Deployed and debugged for real

Deployed to `https://learn-mcp-step-09.maryamfaizan-mcp.workers.dev`.
`list_orders` and `get_sales_summary` initially returned empty rows for
a real, seeded company, even after confirming by hand (via the Neon
connector, as the `learn_mcp_connector` role, with `app.tenant_id`
actually set) that the exact same query against the `step-09` branch
returned real rows. The cause: the Worker's `HYPERDRIVE` binding had
been created from a connection string copied from the wrong source at
some point during setup - a plausible mistake given how many times a
Hyperdrive config gets created across these steps, each needing the
right role *and* the right branch *and* the right database name, and
Cloudflare has no way to show which database a Hyperdrive config
actually reaches once created. Fixed by deleting that config and
recreating it from a freshly, carefully copied connection string
(branch name double-checked in the Neon console before copying).
Confirmed fixed by calling `list_orders`/`get_sales_summary` directly
and seeing the real seeded data (21+ orders, a real monthly revenue
curve) instead of empty arrays.

This is worth remembering for the next step too: when a tool
mysteriously returns no data for a company that's known to have real
rows, check whether the Hyperdrive binding itself points at the
expected branch/database before suspecting the query or RLS - both of
those were actually correct the whole time here.

## Not yet done

- Cross-client testing in ChatGPT - verified rendering and real data in
  Claude (SalesChart confirmed rendering with the real monthly figures
  after the Hyperdrive fix); ChatGPT's MCP Apps support and iframe
  rendering haven't been checked yet, and per the client support
  matrix linked in this step's README, this is the step where the two
  hosts are most likely to actually differ.

## Reflection (write in your own words)

- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:
