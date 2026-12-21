https://learn-mcp-step-15.bashartc14.workers.dev/mcp

# Step 15: Events

## Where subscriptions and threshold state live (the trade-off)

**Chosen: subscriptions in each user's `UserState` Durable Object; threshold state in the outbox key.**

- **Subscriptions (and webhook URLs, secrets, TTLs) live per user** in `UserState`,
  the object step 11 already names `org:<orgId>:user:<userId>:state` from the
  verified token. Each object also keeps a 100-event poll ring, a delivered
  event-ID set for deduplication, and nothing else.
- **Trade-off.** Per-user objects are strongly consistent, small, and match how
  the client owns its subscriptions: a user's subscriptions and secrets are
  never in another user's object. The cost is fan-out. A company-wide event such
  as `sales.threshold_reached` has to find every subscribed user, so the queue
  consumer reads the company's member list and calls each member's object (one
  D1 read plus one DO call per member per event). With one Durable Object per
  company (`org:<orgId>:events`) fan-out would happen in one place, but that
  object would hold every member's subscriptions and webhook secrets and become
  a hot spot and a bigger blast radius. For distributor-sized companies the
  per-user cost is acceptable; the consumer is the place a company-level index
  would be added later if a company grows.
- **Threshold state** is the outbox primary key `(org_id, event_id)` with
  `eventId = sales.threshold_reached:<orgId>:<month>:<threshold>`. Two orders
  crossing the threshold at once both try to insert the same ID, and
  `ON CONFLICT DO NOTHING` lets exactly one win, so a month alerts once without a
  mutable "last threshold" counter that could drift. Each user's object also
  records the delivered event ID, so one user sees it once even if the queue
  redelivers.

## What this step adds

- `order.created` is written whenever `create_order` (or a draft submit) saves
  an order, and `sales.threshold_reached` when that order's month reaches the
  company's `event_sales_threshold` (default 10000, set with
  `set_event_threshold`).
- Both rows go to `public.event_outbox` in the **same transaction** as the
  order. After the commit, the tool sweeps unsent rows and sends
  `{v, tenant, eventId}` to the events queue. A failed send leaves `sent_at`
  NULL, and the next write or `dispatch_pending_events` retries it.
- The queue consumer reloads the row under RLS, re-reads the member list, and
  delivers to each member's object. Poll subscribers get the event in their
  ring; webhook subscribers get a signed POST.
- `events/list`, `events/poll`, `events/subscribe` and `events/unsubscribe` are
  served. `events/stream` (push) answers `Unsupported`: this Worker's `/mcp`
  is a stateless POST endpoint and cannot hold an SSE stream.

## Example flow: an event leads to a task or a widget

1. `create_order` saves an order and, in the same transaction, writes
   `order.created` to the outbox. When the month's sales pass the threshold it
   also writes `sales.threshold_reached` once.
2. The queue publishes the rows and the consumer delivers them to each member's
   `UserState` object. A poll client gets them in its replay ring; a webhook
   client gets a signed POST.
3. The model sees the threshold event. It can:
   - call `list_recent_events`, which renders the **event feed** widget
     (`ui://widgets/event-feed.html`), or
   - call `generate_sales_report` for that month, which returns a task handle and
     renders the **task status** widget.
4. The event feed makes the same choice clickable: a threshold event has a
   "Start sales report" button (it calls `generate_sales_report` through the
   host as the signed-in user) and an order event has a "Show this customer's
   orders" button (it calls `list_orders`).

The event only says what happened (IDs, total, month). The action is a normal
tool call, so it goes through all the usual tenant, role and validation checks;
the payload never tells the model what to run.

## Notes and limits

- Delivery is at least once. Duplicates are made harmless at three levels: a
  deterministic event ID with an outbox primary key, a delivered-ID set in each
  user's object, and `eventId`/`webhook-id` for the receiving client.
- Webhook URLs are checked at subscribe time and again before every delivery:
  https only, no userinfo, and no private, loopback, link-local or local
  hostnames/IP literals. Redirects are never followed (`redirect: "manual"`).
  DNS is not resolved before connecting, because Workers cannot, so a hostname
  that passes the check could still resolve to a private address (DNS
  rebinding); this is a known limit, not a claim of full SSRF protection.
- The Standard Webhooks challenge handshake (proving the endpoint wants
  deliveries before activating) is not implemented yet; step 16 hardening is
  where it belongs.
- Webhook TTLs are granted for at most 24 hours, even when a client asks for no
  expiry, because we would have to retain the subscription for that whole grant.
- Push is not offered (see above). Poll and webhook are the modes in
  `events/list`.
- `compatibilityDate` stays `2026-12-15`: the pinned `@cloudflare/vitest-plugin`
  bundles a `workerd` that rejects newer dates.
- By choice, this step reuses step 14's D1 auth database, Neon branch,
  Hyperdrive configs, settings KV and `BETTER_AUTH_SECRET`; only
  `BETTER_AUTH_URL` differs. The events queue, its DLQ, the Workflow, and the
  Worker's Durable Object namespace are step 15's own.

## Testing

- Unit tests cover the event catalog, webhook URL and secret validation, payload shape and stable IDs.
- Durable Object tests cover per-company isolation, poll cursors and duplicate delivery.
- `test/events-delivery.test.ts` proves the fan-out never crosses companies (the same user ID in two companies reaches two different objects) and that a duplicate delivery is ignored.
- Deployed as `learn-mcp-step-15`; an unauthenticated `/mcp` request answers `401` with the OAuth challenge, as expected.

## How to trigger each event and confirm it arrived

In your MCP client (Claude or ChatGPT, connected to the URL above), as an admin:

1. `emit_demo_event` with `event: "order.created"` - writes a sample order event to the outbox and publishes it.
2. `emit_demo_event` with `event: "sales.threshold_reached"` - the same for the current month's threshold.
3. `list_recent_events` - shows both, newest first, in the event feed widget. That is the confirmation for clients without Events.

The real path works too: `create_order` emits `order.created`, and lowering the target with `set_event_threshold` then creating an order emits `sales.threshold_reached`. A client that supports the Events extension can also call `events/poll` with the event name and a cursor; a webhook client calls `events/subscribe` with its URL and `whsec_` secret.

## Client support (for the submission screenshots)

Checked against the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) on 2026-12-20:

- Claude: the Events extension is not supported yet, so the server still works there and the check uses the `list_recent_events` fallback. Screenshot saved as `claude.png`.
- ChatGPT: Events is supported for webhook delivery only, and a chat cannot register a webhook URL, so the check uses the `list_recent_events` fallback. Screenshot saved as `chatgpt.png`.
