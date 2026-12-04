https://learn-mcp-step-15.taha12ok-mcp.workers.dev/mcp

# Step 15: Events — notes

## Support status (client matrix)
- Claude: no Events support yet (as of the matrix). The rest of the server works there; `list_recent_events` is the fallback.
- ChatGPT: webhook-only support. `list_recent_events` is the fallback there too.

## What was built
- Two events: `order.created` (order id, customer, totals) and `sales.threshold_reached` (month, total, threshold).
- Events stored in Neon `public.events`, scoped by `org_id` with RLS; idempotent via `on conflict (event_id) do nothing`.
- Published through the existing `order-imports` queue (multiplexed by message shape); consumer re-checks membership.
- Subscriptions and the sales threshold live in the caller's `UserState` Durable Object.
- `list_recent_events`, `subscribe_events`, `unsubscribe_events`, `set_sales_threshold` tools.
- Cross-tenant isolation and duplicate-delivery tests in `test/events.test.ts`.

## Deploy notes
- Run `npm run db:migrate` against the step-15 Neon branch (creates `public.events`).
- Create the queue if missing: `npx wrangler queues create order-imports` (reused from step 12).
- Deploy: `npm run build:widgets && npm run typecheck && npm test && npm run deploy`.
- Set `BETTER_AUTH_SECRET` secret if not already.

## Project defence
- (add link after recording)
