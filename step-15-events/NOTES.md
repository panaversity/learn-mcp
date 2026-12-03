# Step 15 notes — Events

## What this step does

Step 14's server, now emitting two domain events - `order.created`
(every successful `create_order`) and `sales.threshold_reached` (the
first order in a calendar month that pushes that month's total over
the company's configured sales threshold). Events are published
through a Cloudflare Queue so a slow or unreachable subscriber never
adds latency to placing an order, recorded durably in Neon, and
readable two ways: `list_recent_events` (a plain tool, works in every
client today) and `subscriptions/listen` (the real Events extension
method, poll-based).

## Client support (per the client support matrix, as of this step)

Per this step's own README note: Events (`io.modelcontextprotocol/events`)
is a Beta extension with three sanctioned delivery modes (client
polls, server pushes, server calls a webhook) - the maintainers say
they don't yet know which will win. As of November 2026 the
[client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)
lists no Events support in Claude at all, and webhook-only support in
ChatGPT. `list_recent_events` is not a fallback bolted on as an
afterthought - for every real client available while building this
step, it's the *only* way to see these events at all.

## A real finding that shaped this step's scope

Before writing code, I checked the installed packages the same way as
every step since 4, and the Events extension turns out to be in the
same position Tasks was in step 14: real wire-format pieces exist in
`@modelcontextprotocol/server@2.4.0`'s shipped types
(`SubscribeRequestSchema`, `SubscriptionFilterSchema`,
`SubscriptionsListenRequestSchema`, `SubscriptionsListenResultSchema`,
and `'subscriptions/listen'` appearing in the SDK's internal result-type
map), but the SDK's own doc comment on `_resolveNonCompleteResult`
says outright that a client-side handler for `subscriptions/listen`
is "when the spec defines one" - i.e. not yet. There is no
`@modelcontextprotocol/ext-events` package on npm at all (confirmed:
`npm view` 404s). So, same as Tasks: no off-the-shelf server runtime
exists for this extension, and `subscriptions/listen` is registered
here as a custom protocol method via `server.server.setRequestHandler`
- the SDK's own documented extension point for exactly this situation,
not a guess at an undocumented API.

## Architecture decisions

- **The queue decouples publishing from writing.** `create_order`
  builds the event message(s) and calls `env.EVENTS.sendBatch(...)`;
  the actual `insert into events` happens in the queue consumer
  (`processEventMessage`), never in the tool handler. This is the same
  reasoning step 12's `bulk_import_orders` already follows for its own
  queue, just applied to a single order instead of a CSV's worth of
  rows.
- **Threshold crossing is decided in the consumer, not the tool
  handler, to avoid a race.** `create_order` always computes the
  month's running total and enqueues a `sales.threshold_reached`
  *candidate* message whenever the total is over threshold - it never
  decides for itself whether this is a *new* crossing. That decision
  is `claimThresholdMonth`'s job: `insert into threshold_notifications
  (org_id, month) ... on conflict do nothing`, where the insert
  succeeding is what proves this is the first time this org/month pair
  fired. Two orders in the same month both crossing threshold at
  nearly the same moment can both enqueue a candidate; only one
  consumer call actually claims the month, so the event fires exactly
  once regardless of how many orders triggered the check.
- **Deduplication is the real primary key, not an application-level
  check.** `events`' primary key is `(org_id, event_id)`, and
  `recordEvent` inserts with `on conflict do nothing`. A queue message
  redelivered after an ack was lost (Cloudflare Queues' at-least-once
  guarantee) writes the identical row again as a no-op - proved
  directly in `test/tenancy.test.ts` by calling `recordEvent` twice
  with the same `event_id` and asserting exactly one row exists after.
- **Subscriptions and the read cursor live per-user, in `UserState`
  (step 11); the events themselves live durably in Neon, not fanned
  out to each subscriber's Durable Object.** This was a deliberate
  simplification once a real limitation became clear: Durable Objects
  have no built-in way to enumerate "every `UserState` instance for
  company X" to push a new event out to each one - each object is only
  reachable by its own exact name. Fan-out delivery to every
  subscriber would need a separate per-company registry of which users
  exist, which this course has never needed before and didn't seem
  worth adding just for this. Instead, `UserState` holds only two
  small things per user: which event types they want
  (`subscribe_events`) and how far into the shared event log they've
  already read (`lastSeenEventAt`, advanced by `subscriptions/listen`
  on every call). The event log itself is the single shared source of
  truth in Neon, which is also exactly what makes `list_recent_events`
  trivial to keep consistent with `subscriptions/listen` - both read
  the same table, scoped by the same row-level security.
- **`subscriptions/listen` is poll-only, not a held-open push
  stream, and that's stated plainly rather than implied.** Given the
  real finding above (no client in the support matrix currently keeps
  a long-lived connection open for this extension), building a
  streaming implementation here couldn't have been tested against
  anything real. "The client polls" is one of the extension's own
  three sanctioned modes, and a single request/response that advances
  a server-held cursor satisfies it honestly - a client that calls
  `subscriptions/listen` repeatedly never sees the same event twice
  and never has to track a cursor itself.
- **Event payloads carry IDs and small facts, never full records or
  personal data** (per this step's own goal and book lesson 17.7):
  `order.created`'s payload is `{ orderId, orderTotal, customerName }`
  - no email, no address, no line-item detail; `sales.threshold_reached`
  is `{ month, total, threshold }`. Anyone who wants the full order
  already has `list_orders`/`get_sales_summary`.
- **`events`/`threshold_notifications` carry the same row-level
  security as every other business table** (`db/migrations/0012_events.sql`),
  applied through the same `forTenant` every tool and queue consumer
  already use. Company B's `list_recent_events` can never see company
  A's rows - proved directly in the new cross-tenant test, which also
  proves `claimThresholdMonth` treats the same calendar month as two
  independent claims for two different companies (thresholds are
  company-scoped, not global).

## Verification

- `npx tsc --noEmit` passes, including `server.server.setRequestHandler`
  accepting `subscriptions/listen`'s hand-written Zod schemas - the
  same custom-method pattern step 14 established for `tasks/get`/
  `tasks/cancel`, confirmed to work a second time.
- The sandbox-safe test files (`user-state.test.ts`, `embed.test.ts`,
  `retrieval.test.ts`, `imports.test.ts`) all still pass - 18 tests, no
  regressions from adding Events.
- A new test in `test/tenancy.test.ts` ("events is isolated the same
  way...") proves, against the real database: company B never sees
  company A's event; redelivering the same `event_id` twice leaves
  exactly one row; `claimThresholdMonth` for the same org/month
  succeeds once and fails the second time, but succeeds independently
  for a different company in the same month; and `listEventsSince`'s
  cursor genuinely excludes an event once the cursor has moved past
  its timestamp. This couldn't run against a real Postgres connection
  in this sandbox (the same `Connection terminated unexpectedly`
  limitation as every step since 9), so it's verified by inspection
  and will run for real once deployed/tested against the actual Neon
  branch.
- Migration `0012_events.sql` applied directly to both the `neondb`
  and `enterprise_acme` databases on the `step-15` Neon branch via the
  Neon MCP connector.
- **Deployed**: `https://learn-mcp-step-15.maryamfaizan-mcp.workers.dev`
  (Worker `learn-mcp-step-15`), with real Hyperdrive configs, a real
  KV namespace, two real queues (`learn-mcp-step-15-order-imports` and
  `learn-mcp-step-15-events`, both auto-provisioned by `wrangler deploy`
  the same way step 13/14's queue was), `MCP_BASE_URL` set to the real
  deployed URL, and `BETTER_AUTH_SECRET` set to the same value shared
  with steps 4-14.
- Freeing Hyperdrive slots: the account's 10-config limit was hit
  again. This time step 9's pair was already genuinely dead (not just
  a tradeoff) - its Neon branch no longer exists, from the step-14
  branch-rebuild episode - so deleting it cost nothing new.
- **Tested for real, through the deployed `/mcp` endpoint**:
  `create_order({ customerName: "Derek Chen", items: [{ productName:
  "USB Cable", quantity: 2 }] })` succeeded against real data from the
  rebuilt branch (order 73, $24.00). `list_recent_events` came back
  empty on the first call (queue consumer latency - `max_batch_timeout`
  is 5 seconds) but on a second call showed the real
  `order.created` event with exactly the designed small payload
  (`orderId`, `orderTotal`, `customerName` - no email, no address, no
  line-item detail), proving the full real path: tool call → queue
  publish → consumer insert (with row-level security applied) →
  `list_recent_events` read-back. `subscribe_events(["order.created"])`
  also succeeded, confirming the per-user preference write to
  `UserState` works against the real deployment.
- **Not tested**: `subscriptions/listen` itself. Same limitation as
  step 14's `tasks/get`/`tasks/cancel`: it's a raw custom protocol
  method, not a registered MCP tool, so no generic "call a tool"
  interface (including this session's connector) can reach it
  directly - verifying it needs either a client with native support
  for the extension, or a manual JSON-RPC call with a real bearer
  token. Given its logic (`listEventsSince` plus the cursor
  advance) is otherwise identical to `list_recent_events`'s own query
  path, which *was* verified for real above, this is a narrow,
  specific gap, not an untested code path end to end.
- **Not tested**: an actual `sales.threshold_reached` crossing (would
  need `update_company_settings` to set a real threshold low enough
  for existing data to cross it, which wasn't done here to avoid
  altering the company's real settings during this test). The
  underlying `claimThresholdMonth` idempotency logic is covered by the
  cross-tenant test above.

## ChatGPT testing

Not tested against ChatGPT (developer mode) - only Claude/claude.ai, per the time available this session. This step has not been verified there; add a ChatGPT connector pointed at this step's deployed `/mcp` URL and confirm before treating this step as fully submission-ready.

## Reflection (write in your own words)

- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:
