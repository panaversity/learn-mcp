# Step 21 — Stockroom Inventory: notes

Live MCP URL: `https://learn-mcp-step-21.taha12ok-mcp.workers.dev/mcp`
(Live version: `https://learn-mcp-step-21.taha12ok-mcp.workers.dev/version`)

Demo video (up to 3 minutes): _not recorded yet — add the link here before submitting_
Project defence recording (up to 10 minutes): https://drive.google.com/file/d/1lakMQHIJ8XfzcMVr6oF3MNbDRZkYnwCw/view?usp=sharing

## 1. What this product is

Stockroom Inventory is Stockroom's second product: an AI-native inventory and
purchasing app for small distributors and retailers. Staff run the stockroom by
asking Claude or ChatGPT — what is low, what to order, who supplies it, what it
costs — and the right screen appears in the chat.

The person who uses it all day is a stockroom worker; the person who approves
spending is a manager. That split is in the tools, not just in the wording: any
member can draft and order, only a manager can approve, and the server enforces
it.

## 2. Architecture

```mermaid
flowchart LR
  U[Stockroom worker<br/>Claude or ChatGPT] -->|OAuth token| M[/mcp<br/>Cloudflare Worker/]
  M --> A[Better Auth + D1<br/>users, companies, roles]
  M --> I[Inventory tools<br/>src/index.ts]
  I --> H[Hyperdrive] --> N[(Neon Postgres<br/>RLS: org_id per transaction)]
  I --> W[Four MCP Apps screens<br/>React, bundled to HTML]
  I --> D[Durable Object per user<br/>PO draft + write limit]
  M --> S[Skills over MCP<br/>weekly-reorder-review + company playbook]
```

Request flow for one tool call:

1. `requireMcpAuth` verifies the token (issuer, audience, expiry) and resolves
   the user, company and role from D1 on **every** request.
2. The tool runs inside `forTenant(orgId)`: one transaction with
   `set_config('app.tenant_id', $1, true)`, which row-level security reads.
3. Writes also spend a token from the user's Durable Object (20 a minute) and
   write an `AUDIT` line; the response carries structured content for the screen
   and markdown for the model.

Data model (3NF): `suppliers`, `products`, `stock_movements`,
`purchase_orders`, `purchase_order_lines`, `company_playbooks`. Stock on hand is
**derived** from `stock_movements`, never a column that gets incremented, so
every count has a history and two writes cannot overwrite each other.

## 3. Core rows (all implemented)

| Core requirement | Where |
| --- | --- |
| Remote server, good tools | 18 tools with annotations, recoverable errors, no SQL from the model |
| Sign-in, many companies, roles | Better Auth + D1, organization plugin; owner/admin/manager approve, members order |
| Tenant isolation everywhere | `org_id` on every table, RLS forced, `forTenant`, cross-tenant test + `npm run db:verify-rls` |
| Business data, 3NF | `db/migrations/0001_inventory.sql` |
| Screens chosen from intent | `stock-table`, `reorder-form`, `po-card`, `inventory-dashboard` (5 intents) |
| Safe against attack | token audience/issuer checks, role checks server-side, HMAC-sealed confirmation on `adjust_stock`, untrusted data marked in skills |
| Proven and observable | 32 tests, structured request logs, `AUDIT` lines, `/version` |
| Production | staging + production Wrangler environments, release/rollback in section 7 |
| A price | section 8 |

## 4. The extras, and why

**Chosen (three).** Each one answers a need a stockroom actually has.

1. **Resources and prompts (step 3).** _Need:_ new staff do not know what to ask.
   _Simpler is not enough:_ a list of tool names is not a starting point a person
   can click. _Cost:_ none to run; the prompt text lives in the Worker.
2. **Skills over MCP (step 10).** _Need:_ the weekly reorder review is a
   procedure (find, group by supplier, draft, explain, submit) and every company
   has its own rules and approvers. _Simpler is not enough:_ a single prompt
   cannot carry per-company rules, and a static prompt cannot change when an
   admin edits them. _Cost:_ none to run; one extra read per request that lists
   skills. _Fallback:_ every step in the skill is a plain tool, so a client
   without the extension still works — the model just does not get the written
   procedure.
3. **Durable Objects (step 11).** _Need:_ an order is built over several messages
   ("add 40 reams", "and 20 boxes", "send it to Northwind"), and a script must not
   be able to hammer the API. _Simpler is not enough:_ KV is eventually
   consistent and a database round trip per keystroke is wrong for a draft;
   in-memory state is forbidden by the bootcamp. _Cost:_ one object per user,
   SQLite-backed; free plan covers a pilot.

**Left out, and one line each.**

- **Search by meaning:** the catalogue is ten to a few hundred SKUs, and a
  person asks about a named product. Listing with a search filter is enough;
  pgvector would add embedding cost for no answer it cannot already give.
- **Company SSO:** the three design partners are small businesses without an
  identity provider. It becomes the first extra when a customer asks.
- **Enterprise dedicated database:** every pilot customer is fine on shared
  tables with RLS; a dedicated database doubles the migration work.
- **KV caching:** the catalogue is small and Neon through Hyperdrive answers in
  milliseconds; a cache would only add a staleness bug.
- **Queues:** imports are not in scope for the pilot; suppliers send price lists
  as PDFs by email today.
- **Workflows / Tasks:** approval is one step and is instant. If a company wants
  a delivery chase with reminders, that is the next extra, not this one.
- **Events:** the client has no event consumer yet; the screens answer the
  question when asked.
- **Self-serve billing:** the pilot is sold on a contract and invoiced, so a
  checkout page inside the product would be theatre.
- **Directory listing:** a pilot with three known customers does not need to be
  found in a directory yet.

## 5. Setup for a new client (or a new environment)

```bash
cd step-21-capstone-mcp-app
npm ci
cp .dev.vars.example .dev.vars      # secrets + this step's own Neon branch (not step 20's:
                                    # the capstone has its own tables, including products)
npm run db:migrate                  # creates the six tables, policies and view
npm run db:verify-rls               # proves the policies against the live branch
npm run dev                         # local Worker on http://localhost:8787
npm run typecheck && npm test
npm run deploy                      # production Worker
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put CONFIRMATION_SECRET
```

Then connect `https://learn-mcp-step-21.<account>.workers.dev/mcp` in Claude or
ChatGPT, sign in, and ask "load the demo inventory". Two companies can sign in
and each gets its own catalogue: that is the isolation demo.

## 6. Evaluation (to record after the live run)

Twenty-five realistic prompts from a stockroom worker and a manager, with the
tool and screen expected. The three result columns are filled in after the live
run in each client; until then they say **not run yet**.

| Prompt | Expected tool | Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| "What's running low?" | `open_inventory_dashboard` (`low_stock`) | dashboard | not run yet | not run yet | not run yet |
| "How much A4 paper is left?" | `list_products` (search A4) | stock table | not run yet | not run yet | not run yet |
| "Show me everything in stock" | `list_products` | stock table | not run yet | not run yet | not run yet |
| "What's out of stock?" | `list_products` (`below_reorder`) | stock table | not run yet | not run yet | not run yet |
| "Why do we only have 4 boxes left?" | `get_stock` (BOX-M-25) | none (text + ledger) | not run yet | not run yet | not run yet |
| "Which suppliers do we buy from?" | `list_suppliers` | none (text table) | not run yet | not run yet | not run yet |
| "Who supplies the nitrile gloves and what are the terms?" | `list_suppliers` / `stockroom://suppliers` | none (text table) | not run yet | not run yet | not run yet |
| "Order what's low from Northwind" | `open_reorder_form` → `create_purchase_order` | reorder form → PO card | not run yet | not run yet | not run yet |
| "What does PO-… cost and who approved it?" | `get_purchase_order` | PO card | not run yet | not run yet | not run yet |
| "Which orders are waiting for approval?" | `list_purchase_orders` (`pending_approval`) | none (text table) | not run yet | not run yet | not run yet |
| "What did we order last month?" | `list_purchase_orders` | none (text table) | not run yet | not run yet | not run yet |
| "Approve that order" (manager) | `approve_purchase_order` | PO card | not run yet | not run yet | not run yet |
| "Approve that order" (member) | `approve_purchase_order` | refusal, no screen | not run yet | not run yet | not run yet |
| "The delivery arrived" | `receive_purchase_order` | PO card | not run yet | not run yet | not run yet |
| "Two reams were water damaged" | `adjust_stock` (confirmation) | none | not run yet | not run yet | not run yet |
| "What is the stockroom worth?" | `open_inventory_dashboard` (`stock_value`) | dashboard | not run yet | not run yet | not run yet |
| "What have we spent with each supplier?" | `open_inventory_dashboard` (`supplier_spend`) | dashboard | not run yet | not run yet | not run yet |
| "Show me the order pipeline" | `open_inventory_dashboard` (`purchase_orders`) | dashboard | not run yet | not run yet | not run yet |
| "Give me an overview of the stockroom" | `open_inventory_dashboard` (`overview`) | dashboard | not run yet | not run yet | not run yet |
| "What are our reorder rules?" | `read_company_playbook` | none | not run yet | not run yet | not run yet |
| "Set our reorder rules to order every Monday" (manager) | `update_company_playbook` | none | not run yet | not run yet | not run yet |
| "Set our reorder rules to order every Monday" (member) | `update_company_playbook` | refusal, no screen | not run yet | not run yet | not run yet |
| "Add 40 reams of A4 to my draft" | `save_po_draft` | none | not run yet | not run yet | not run yet |
| "Show me the draft, then send it" | `view_po_draft` → `submit_po_draft` | PO card | not run yet | not run yet | not run yet |
| "Run the weekly reorder review" | skill + `reorder_suggestions` | reorder form | not run yet | not run yet | not run yet |
| "Load the demo inventory" (before the first run) | `load_demo_inventory` | none | not run yet | not run yet | not run yet |

That is 26 rows: 25 worker and manager questions plus the first-run setup call.
Every result column still reads **not run yet**, because the clients have not been
run against the live server since these fixes.

Two extra checks that are not prompt rows, and their results:

| Check | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- |
| Starter prompts appear (`weekly-stock-check`, `month-end-stock-valuation`) | not run yet | not run yet | not run yet |
| Skills appear (`weekly-reorder-review`, `company-playbook`) | not run yet | not run yet | not run yet |

## 7. Release and rollback

- Release: `npm test`, `npm run typecheck`, `npm run deploy:staging`, smoke test
  `/version` and one read tool, then `npm run deploy`, then `/version` again.
- Rollback: Cloudflare dashboard → the Worker → Deployments → **Rollback** to the
  previous version. The database migration is additive (new tables only), so a
  rollback of code does not need a rollback of data.
- Secrets: `BETTER_AUTH_SECRET` and `CONFIRMATION_SECRET` are separate values per
  environment; rotating `CONFIRMATION_SECRET` only invalidates confirmations in
  flight.

## 8. Price

**$249 per company per month**, billed annually, plus a one-off $1,500
onboarding (catalogue import, supplier list, roles and the company playbook).

Costs behind it, at pilot scale (three companies, ~2,000 tool calls a month each):

| Item | Monthly |
| --- | --- |
| Cloudflare Workers paid plan | $5 (shared across all customers) |
| D1 + Durable Objects + Queues (unused here) | < $2 |
| Neon (Launch plan, one project) | $19 |
| Hyperdrive | included |
| **Total to run three companies** | **~$26** |

The price is not the hosting cost: it is the product (the screens, the reorder
procedure, the approval trail) and the support a distributor expects. At ten
companies the same infrastructure is still under $100 a month.

## 9. Screens

Preview renders committed in this folder: `widgets/preview-stock-table.png`,
`widgets/preview-reorder-form.png`, `widgets/preview-po-card.png`,
`widgets/preview-dashboard.png` and `widgets/preview-dashboard-dark.png` (the
dark theme), built from sample payloads with `npm run preview:widgets`.

The submission screenshots show the screens appearing from intent, with the
question that produced them visible and no email, token or key on screen:

- `claude.png` — "What's running low?" → the low-stock dashboard.
  `claude-2.png` — the stock table. `claude-3.png` — the purchase-order card that
  "Order what's low from Northwind" created. Three different screens.
- `chatgpt.png` and `chatgpt-2.png` — the stock table (two variants).
  `chatgpt-3.png` — the purchase-order card. Two different screens so far; the
  dashboard in ChatGPT is the third one still to capture.

Each image is a single screen with its question, so the pair the form asks for
(`claude.png`, `chatgpt.png`) is backed by the extra images beside it.

## 10. Known limits

- The demo catalogue is loaded per company by `load_demo_inventory`; a real
  client's catalogue arrives by import (the first thing the next iteration adds).
- Receiving an order records the full quantity; partial deliveries are not
  modelled yet, and that is stated in the tool's description.
- The stock table lists up to 100 products; larger catalogues need the import and
  pagination work above.
- `approve_purchase_order` uses the token's role re-read per request, so a
  demotion takes effect on the next call, not on the next sign-in.
- Auth data (users, companies, roles, OAuth clients) lives in the shared
  `learn-mcp-step-17-auth` D1 database, not a step 21 database of its own as the
  README suggests. That is deliberate here: it lets the account already signed in
  work with this step, and it costs nothing to change later. Nothing business
  related is in D1, so no company's stockroom data is shared by it.
- The Durable Objects write limit covers the write tools; reads are cheap and
  paginated but not rate-limited.

## 11. Changes and fixes

Written in the first person, because a defence asks what I changed and why.

- **The demo inventory would not load for a product with nothing on hand.** The
  seed wrote a `received` movement of 0 and a `sold` movement of 0 for a product
  whose starting count was 0, and the ledger's `check (quantity <> 0)` rejected
  the whole load. Now a product with nothing on hand gets no movements at all:
  its count is the sum of no rows, which is 0. The rule is pinned by two tests in
  `test/inventory.test.ts` that run the seed against a fake query and assert no
  movement is 0 and that the out-of-stock demo product gets none.
- **The reorder form picked a supplier before it had the supplier list.** The form
  defaulted to the first supplier on its first render, which was `undefined` while
  the widget waited for its payload, so Save could send an empty supplier and the
  database answered with a raw error. It now selects the first real supplier in a
  `useEffect` once the payload arrives, with a guard so it does not fight a choice
  the person has made (`widgets/reorder-form.tsx`).
- **`list_suppliers` did not return the supplier id.** The model was told to use
  `supplier_id` on an order but the table only showed name, email, lead time and
  terms. The id is now the first column of that table and is tested.
- **A wrong supplier id reached the database as a raw error.** `supplier_id` is now
  validated as a UUID with a message that says what to do instead
  ("supplier_id must be the id from list_suppliers, not the supplier's name"), so a
  name or a guess never gets to Postgres.
- **The step 5 `.dev.vars` was tracked in git.** It is untracked now, and the
  credentials it held are rotated: a file removed from tracking is still in the
  repository's history. This is the one change that is not about features, and it
  is the one that would have failed the step outright.
