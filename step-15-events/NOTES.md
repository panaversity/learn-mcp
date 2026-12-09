Live MCP server: https://learn-mcp-step-15.aqma.workers.dev/mcp

# Step 15 notes: Events

## What the server emits

- `order.created`: a new order from `create_order` or `submit_draft` (not one per row of a bulk import). Payload: order number, date, customer **name** (never the email), total in US dollars, number of products.
- `sales.threshold_reached`: the first order that takes a month's sales to the company's monthly target (`monthly_sales_target`, set by an admin with `update_company_settings`; 0 removes it). Sent once per company, month and target. Payload: month, total, target, the order that reached it.
- Both are defined in one place, `src/events/definitions.ts`: one Zod schema per payload gives the type, the runtime check and the JSON Schema that `events/list` sends. Neither event takes arguments: the company always comes from the token.

## How an event travels

1. **Outbox.** The order and its events are written in one transaction (`events` table, migration 0016). A rolled-back order leaves no event. A committed order always has one, even if the Worker stops right after COMMIT.
2. **Queue.** After COMMIT the tool puts a pointer (event ID, name, tenant envelope) on `learn-mcp-step-15-events`. If that send fails, it's logged and the tool still answers. A cron every 5 minutes (`scheduled()`) re-queues anything still unpublished.
3. **Consumer.** It reads the event back from its own company's outbox, asks the company's `CompanyEvents` object for that event's webhook subscribers, re-checks each subscriber's membership right then, skips anyone who already got this event, and POSTs a signed copy to each of the others. Once every subscriber is served (or suspended), it marks the event published.
4. **Poll.** A client calling `events/poll` reads the outbox directly with a cursor (the event's sequence number). Poll needs no subscription.

Duplicates: each event has one `eventId` (a uuid) for life. Webhook retries reuse `webhook-id: msg_<eventId>`, the `CompanyEvents` object remembers what it delivered to each subscription for 7 days, and a poll cursor never returns the same event twice.

## Where subscriptions live, and why

I put them in **one Durable Object per company** (`CompanyEvents`, named `org:<orgId>:company`), not in each user's `UserState` from step 11.

- **Per user (UserState).** Simple, and each user's subscriptions are naturally apart from everyone else's. But both events concern the whole company, so for every event the consumer would first have to list the company's members (from D1) and then call each member's object, even the many who subscribed to nothing.
- **Per company (CompanyEvents).** There is one place to ask "who wants `order.created` in this company?", so fan-out is a single call. The cost is that one object holds every member's subscriptions, so it has to keep them apart itself: each row records its user, only that user can refresh or remove it, a removed member's subscriptions are deleted the next time an event finds them, and there are caps (10 per user, 50 per company).

The "last threshold sent" state is **not** in a Durable Object. It is the `threshold_events` table in Neon, written in the same transaction as the order, because "send once" has to commit or roll back together with the order that triggers it.

## Webhooks: the checks I do myself

- At subscribe time and again before every send: https only, port 443, no user name or password in the URL, no `localhost` or `.local`/`.internal`-style names, and every address the host resolves to (DNS over HTTPS) must be outside the IANA special-purpose ranges (private, loopback, link-local, CGNAT, documentation, multicast, NAT64, 6to4 and so on).
- Redirects are never followed (`redirect: "manual"`), and a 3xx counts as a failure.
- Before the first send to a URL, the receiver must echo a verification challenge.
- Every POST is signed (`webhook-signature: v1,<HMAC-SHA256>`, the Standard Webhooks scheme the spec uses) with the secret the client chose.
- **Known limit:** Workers' `fetch()` resolves the host again by itself, so a host that changes its DNS answer between my check and the connection (DNS rebinding) could slip through. Closing that needs a way to connect to the checked IP, which Workers' fetch doesn't offer.

## From an event to a widget or a task (example flow)

Every delivered event carries suggested next calls in `_meta["stockroom/next-actions"]` (`src/events/actions.ts`), each with its tool, ready-made arguments, what it shows, and why:

| Event | Suggested call | What the user sees |
| --- | --- | --- |
| `order.created` | `list_orders` with `from` = `to` = the order's date, `limit` 10 | OrdersTable widget with the new order |
| `sales.threshold_reached` | `get_sales_summary` with `group_by: "month"`, `to` = the month's last day, `limit` 6 | SalesChart widget: the month against the five before it |
| `sales.threshold_reached` | `generate_sales_report` with `year` = the month's year (or `start_sales_report` without task support) | TaskStatus widget: the year's report, built as a task |

They are suggestions, never commands. An event authorizes nothing, so the model offers the call and the user decides. The arguments are built only from the payload's typed fields (dates, month, year), so free text such as a customer's name never ends up in a call.

**Example flow** (tested in `test/events/next-actions.test.ts`):

1. A manager's assistant polls `order.created` with `cursor: null`, which starts from now.
2. A sales rep creates order SO-00366 with `create_order`. The order and its event commit together.
3. The next poll returns the event: "SO-00366, Harbor Street Mart, $249.00", with the suggestion `list_orders {from: today, to: today, limit: 10}`.
4. The model says "New order SO-00366 from Harbor Street Mart. Want to see today's orders?" When the user says yes, it calls the suggestion and the **OrdersTable** widget shows the order.
5. Later, an admin sets a monthly target of $10,000 (`update_company_settings`). The order that takes December past it sends `sales.threshold_reached`. The model congratulates the team, shows the **SalesChart** (`get_sales_summary`), and offers the 2026 report. If the user says yes, `generate_sales_report {year: 2026}` starts a **task**, and the TaskStatus widget follows it to the finished report.

In clients without Events (Claude today), the same flow starts from `list_recent_events` (prompt 6): "anything new since this morning?"

## Delivery modes and client support

- **Offered:** poll (`events/poll`) and webhook (`events/subscribe`, `events/unsubscribe`).
- **Not offered:** push (`events/stream` answers Unsupported). A stateless Worker would need a Durable Object to hold each open stream, and no client I test with uses push yet.
- **Client support** ([matrix](https://modelcontextprotocol.io/extensions/client-matrix), checked 2026-12-03): Claude (web, Desktop, Code) has an empty Events cell. ChatGPT lists **Webhook** only. The matrix shows no date, and says most implementations follow the draft spec.
- The SDK (`@modelcontextprotocol/server` 2.4.0) has no Events runtime and doesn't check the `Mcp-Name` header for `events/*`, so `src/events/protocol.ts` registers the methods by hand, as step 14 did for Tasks.

## How to trigger each event and confirm it arrived

Connect `https://learn-mcp-step-15.aqma.workers.dev/mcp` in Claude and in ChatGPT as before (same sign-in as steps 04 to 14, since they share the sign-in database). Use a company that has sales data.

**1. `order.created` (Claude, through the fallback)**
- Ask: *"Create an order for Harbor Street Mart: 1 Barcode Scanner."*
- Then ask: *"Anything new? List recent events."* `list_recent_events` should show `order.created` with the new order number, the customer name and the total, and offer to show today's orders.
- Say yes: the OrdersTable widget shows the order. Screenshot this as `claude.png`.

**2. `sales.threshold_reached`**
- As an admin, ask: *"Set our monthly sales target to 1 dollar."* (`update_company_settings`, `monthly_sales_target: 1`)
- Create one more order, then ask for recent events. You should see `sales.threshold_reached` for this month **once**. A second order this month adds only another `order.created`.
- Accept the suggested chart (SalesChart) and, if you like, the report for the year (a task in clients that support Tasks).
- Put the target back: *"Remove the monthly sales target."* (0 removes it)

**3. ChatGPT (webhook support only, per the matrix)**
- Repeat step 1 in ChatGPT. Until ChatGPT subscribes to this server's events by webhook, `list_recent_events` is how you confirm the event, as in Claude. If ChatGPT offers to subscribe, it must pass the verification challenge first, and `npx wrangler tail learn-mcp-step-15` then logs `event_subscription_created` and, per order, `event_delivered`.

**4. See it in the logs** (run `npx wrangler tail learn-mcp-step-15` in the step folder while you test):
- After an order: `event_delivered` per webhook subscriber. With none, there is no log line, and the event is simply marked published.
- Every 5 minutes: `events_swept` appears only when an event had to be re-queued.

## Results

Tested on 3 December 2026 against `https://learn-mcp-step-15.aqma.workers.dev/mcp`. Neither client subscribed through the Events extension, so both used the `list_recent_events` fallback, as planned.

**Claude (claude.ai)** (`claude.png`, `claude-1.png` to `claude-4.png`)

| Test | What I did | What happened | Pass |
| --- | --- | --- | --- |
| `order.created` | Created an order for Harbor Street Mart (1 Barcode Scanner), then asked "Anything new? List recent events." | Order SO-00369 ($129.00) was saved. `list_recent_events` showed one New order event for SO-00369, Harbor Street Mart, 1 product, $129.00, with no email in it. | ✅ |
| Next action: widget | Said "yes" to the offer to show orders and sales. | The OrdersTable widget showed SO-00369 at the top (369 orders), and the SalesChart showed December's $129.00 against earlier months. | ✅ |
| `sales.threshold_reached` | Set the monthly sales target to $1, then created another order (1 USB-C Cable). | The next list showed two events from order SO-00370: Sales target reached (December at $135.50 against $1.00) and New order (SO-00370, $6.50). | ✅ |
| Sent only once | Set the target to $1 again and asked again. | Claude confirmed the target was already $1 and that December's event had already fired. No second threshold event appeared. | ✅ |
| Clean-up | "Remove the monthly sales target." | The target was removed (stored as none). | ✅ |

**ChatGPT** (`chatgpt-1.png`, `chatgpt-2.png`)

| Test | What I did | What happened | Pass |
| --- | --- | --- | --- |
| `order.created` | Asked "Anything new? List recent events." in the ChatGPT company. | One New order event: SO-00365, Harbor Street Mart, $129.00, 1 item. No target event, as expected with no target set. | ✅ |
| Next action: widget | Said "yes" to seeing the order. | The OrdersTable widget showed SO-00365 only, so the suggested call filtered to that day. | ✅ |
| Monthly target | Set the target to $1, then asked to remove it. | ChatGPT asked to confirm before each change and updated the setting. I didn't create an order while the target was set, so I saw `sales.threshold_reached` in Claude only. | ✅ (partial) |

**Isolation:** each client saw only its own company's orders and events. Claude's company had SO-00369 and SO-00370, and ChatGPT's company had SO-00365. Neither list showed the other company's orders. The automated cross-company tests also pass (279 tests).

**What surprised me:** before the second order, Claude predicted that December would not send the target event, because the month was already over $1. It did send it, because the event goes out with the first order after the target is set, as long as none was sent that month. Claude corrected itself in the next answer. The event description could say this more clearly.

**Client support (matrix checked 2026-12-03):** Claude has no Events support listed, so the fallback tool did the job. ChatGPT lists webhook only, but it didn't offer to subscribe to this server, so no webhook was delivered in my test. Push isn't offered by this server.

## Practice questions

Practice: 1 B, 2 A, 3 D, 4 C, 5 B, 6 A, 7 D, 8 C, 9 B, 10 D

## Reflection

### What I learned

I learned how to let an MCP server speak up on its own when something important happens—like a new order coming in or monthly sales hitting a target—instead of making the AI keep asking for updates over and over. I also learned that since MCP Events (io.modelcontextprotocol/events) is still in beta and clients handle it differently (polling, pushing, or webhooks), it's smart to attach unique IDs to avoid duplicates and keep a plain list_recent_events fallback tool ready.

### What was hard, and how I got past it

The trickiest part was making sure events don't get lost, sent twice, or accidentally leaked to the wrong company when nobody is actively watching. I got past this by writing events to an outbox table in the exact same database transaction as the order, passing them through a Cloudflare Queue so slow clients never block a tool call, and locking every event inside a tenant envelope so subscribers only ever see their own company's updates.

### What I will learn next on my own

Next, I want to explore how to harden this setup against real-world security threats and SSRF risks on webhooks in Step 16: Security Hardening for MCP Servers, and keep tracking the Extensions client support matrix to see when native Events support lands in Claude.