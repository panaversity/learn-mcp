# Step 11: Per-User State with Durable Objects

Live `/mcp` URL: `https://learn-mcp-step-11.taha12ok-mcp.workers.dev/mcp`

Date: 2 December 2026

## What this step adds

The `/mcp` handler is still stateless (`createMcpHandler`, no session, nothing in
Worker memory between requests). Two things cannot live there, so they moved into
a **Durable Object per signed-in user**:

| State | Where it lives | Why not somewhere else |
| --- | --- | --- |
| Draft order (customer + lines), built over several messages | `USER_STATE` Durable Object | KV can be a minute stale, and two calls could disagree; the draft must be exact |
| Write-call counter (20 a minute per user) | Same object | Neon would need locking for a counter that is thrown away every minute |

New tools: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`. The
counter is checked at the start of every write tool (`create_order`,
`add_to_draft`, `clear_draft`, `submit_draft`, `seed_my_company_data`,
`add_policy_document`, `load_demo_policies`, `update_company_playbook`). Read tools
do not spend a token.

The server now registers **20 tools** (16 from step 10 plus these four).

## The object has a name, and the name is the tenancy boundary

`tenantObjectName(identity)` returns `org:<orgId>:user:<userId>` — the same prefix
shape as the KV note keys from step 4, and built **only** from the verified token's
identity (`resolveIdentity`, step 7). No tool takes a name, a user id or a company
id, so a model cannot ask for someone else's object. The same user id in two
companies gets two different objects, which `test/user-state.test.ts` checks.

The object is **not** one per MCP session. That was the old `McpAgent` pattern;
with a stateless handler there is no session, so state is keyed by who is calling.

## Files

- `src/user-state.ts`: `tenantObjectName`, the `UserState` Durable Object class
  (JSON operation protocol: `read_draft`, `write_draft`, `clear_draft`,
  `take_write_token`), the pure `decideRate` rule, `draftIsStale`, and
  `getUserState(env, identity)` — the client the tools use. Throws a clear
  `UserStateSetupError` if the binding is missing.
- `src/orders.ts`: `saveOrder(query, orgId, orgName, input)`, the one place an order
  is written. `create_order` and `submit_draft` both call it, so both are priced
  from the catalogue (`p.list_price`), both generate the id in the database, and
  both roll back as a unit inside `forTenant`.
- `src/index.ts`: the four draft tools, `takeWriteSlot()` (rate limit), `state` in
  `ServerOptions`, and `export { UserState }` so the binding can find the class.
- `wrangler.jsonc`: `durable_objects` binding `USER_STATE` → `UserState`, and
  migration `v1` with `new_sqlite_classes: ["UserState"]` (SQLite-backed storage,
  which is the kind the free plan allows; the code uses the same `ctx.storage`).
- `test/user-state.test.ts` (11 tests): the real object inside workerd — write,
  read, clear, two users kept apart, ten simultaneous calls counted exactly 1–10,
  the 21st refused, the window rolling over, plus the pure rate rule and draft TTL.
- `test/draft.test.ts` (10 tests): the draft flow through the real `/mcp` handler —
  survives a new server instance (a new request), writes nothing while drafting,
  replaces a repeated product, refuses a draft with no customer, saves and clears,
  keeps the draft when a product is gone, and the rate limit across write tools.
- `test/memory-state.ts`: a test-only stand-in for the object that applies the
  same `decideRate` rule, used by the tests that are about tools, not storage.

## Behaviour worth knowing

- **Draft merge:** adding the same product twice replaces its quantity instead of
  doubling the line, so a retried call cannot inflate an order. At most 20 lines.
- **Prices are never in the draft.** A rep could see a stale price otherwise; the
  catalogue prices the order at submit, inside the transaction.
- **Submit clears the draft only after the transaction commits.** If the customer
  or a product is gone, nothing is saved, the draft stays, and the message says
  which line to fix. If the write succeeds but the clear fails, the tool says so
  and asks for `clear_draft`, so the order is not submitted twice.
- **Rate limit:** fixed one-minute window, 20 write calls per user. The refusal is
  a normal tool error (`isError: true`) naming the wait in seconds, so the model
  can tell the user when to retry. Fixed windows are simple to explain and exact
  here, because only one instance of an object runs at a time; a refusal does not
  extend the window.
- **Alarm:** every draft write sets an alarm for `updated_at + 24h`. An object with
  an alarm is woken for it even after eviction, so an abandoned draft is deleted a
  day later with no traffic and no cron job. A newer write moves the alarm, and
  `alarm()` reschedules instead of deleting when the draft is not stale yet.

## Deploy (this step's own resources)

```bash
npm install
npm run build:widgets
npm run db:migrate                 # Neon branch step-11, migrations 0001–0005
npx wrangler d1 create learn-mcp-step-11-auth
# paste database_id into wrangler.jsonc
npx wrangler d1 migrations apply learn-mcp-step-11-auth --remote
npx wrangler hyperdrive create stockroom-step-11 --connection-string="postgresql://...step-11 pooled..."
# paste id into wrangler.jsonc, then
npx wrangler hyperdrive update <id> --caching-disabled
npx wrangler secret put BETTER_AUTH_SECRET
npm run deploy
```

No new secret and no new account: the Durable Object ships with the Worker. The
`migrations` block creates the class on first deploy.

## Where to see it in Cloudflare

Dashboard → **Workers & Pages** → `learn-mcp-step-11` → **Durable Objects** tab
under the Worker (or **Storage & Databases → Durable Objects** → namespace
`UserState`): one row per user, named `org:<orgId>:user:<userId>`. `wrangler tail`
shows the tool calls; the object's own logs appear there too.

## Checks run

- `npm run typecheck` — clean (wrangler types regenerated: `USER_STATE` typed as
  `DurableObjectNamespace<UserState>`).
- `npm test` — **86 tests / 10 files pass**, including the three new object tests
  and the ten draft-tool tests.
- `npx wrangler deploy --dry-run` — uploads 7474 KiB, **1451.74 KiB gzipped**, with
  `env.USER_STATE (UserState)` listed as a Durable Object binding.

Not verified from this machine: a real deploy and the flow in Claude/ChatGPT (both
need the learner's Cloudflare, Neon and client accounts). See the prompts below.

## Prompts to test in Claude and ChatGPT

1. `Start a draft order for Ayesha Traders: 2 heaters and 1 ladder. Don't save it yet.`
   → `list_customers`, `list_products`, `add_to_draft`.
2. `Show me the draft.` → `view_draft` (same draft, new request: state survived).
3. `Add 4 more heaters to the draft.` → `add_to_draft` replaces the line, not doubles it.
4. `Submit the draft.` → `submit_draft`; the order is saved and the draft is empty.
5. `View the draft again.` → "no draft order" (it was cleared).
6. Rate limit: ask for a deliberately repetitive write action until the 21st write
   call in a minute is refused, and confirm the message names the wait.
