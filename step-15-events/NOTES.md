Live `/mcp` URL: **https://learn-mcp-step-15.learn-mcp-step-14.workers.dev/mcp** (deployed 2026-12-09)
Defence video: https://youtu.be/YtzIf-X3omU

# Step 15 implementation notes

## Event-to-task and widget example flow

1. A manager subscribes to `sales.threshold_reached` for the signed-in company using webhook delivery. The webhook endpoint verifies the signed callback and stores each occurrence by `eventId` before acknowledging it.
2. When the outbox consumer delivers the threshold event, the endpoint forwards the small event to its MCP client. The event is a signal, not permission to act; follow-up tool calls still use the user's normal authorization.
3. The agent starts a monthly sales report Task using the existing sales tools, checks its status, and summarizes the result. It can present the sales summary with the existing `ui://sales-chart` widget. The widget data comes from the tenant-scoped sales tool, not from an expanded event payload.
4. If the client is offline, it resumes from the stored event cursor (or uses `events/poll`) and deduplicates by `eventId`. A client without Events uses `list_recent_events`.

Subscriptions are stored per user in the `org:<orgId>:user:<userId>` Durable Object and indexed by company in Neon for queue fan-out. This keeps user secrets with that user's state while allowing the consumer to enumerate same-company subscribers. Poll requests use the verified company from the OAuth caller, RLS, and an explicit `org_id` filter; callers cannot choose tenant IDs.

This is an example flow, not deployment or client-test evidence. Add the learner's live URL, client support results, screenshots, defence link, and reflection only after performing those steps.

## Client support (checked 2026-12-09)

From the [extension support matrix](https://modelcontextprotocol.io/extensions/client-matrix):

- **Events** (`io.modelcontextprotocol/events`): Claude (web, Desktop, Code) is not listed as supporting it; **ChatGPT** supports **webhook** delivery only; OpenCode supports push; a few other clients support poll/push/webhook.
- So in Claude, verify the rest of the server still works and use `list_recent_events` as the fallback; ChatGPT can test webhook delivery.
- Events is still a **Beta** extension, so re-check the matrix before testing.

## Local verification (2026-12-09)

- `npx tsc --noEmit` passes; `npx vite build` passes.
- Node tests: **68 passed**, 116 skipped. The skipped suites need a real local Postgres (Docker stopped). The event tests that run cover: duplicate delivery ignored (idempotent consumer), no cross-company delivery, removed member's subscription deactivated, outbox drain, threshold event, queue wiring, webhook/protocol rendering.
- Not deployed yet: `wrangler.jsonc` still has placeholder D1/Hyperdrive/KV ids, there is no live URL, and the free-plan D1 (10/10 used) and Neon branch limits need cleanup before this step's resources can be created.

## Deployment setup (2026-12-09)

- Cloudflare account: `Zaminalam20@gmail.com's Account` (`b9df5faf18a45f2389b6236893a80388`). **The deploy is blocked**: the account's email is not verified, so Workers upload fails with `code: 10034`.
- D1 `learn-mcp-step-15-auth` (`02af1c9c-5867-41bc-aea9-d94f5bef5b94`), auth migrations `0001`-`0002` applied remotely.
- KV `learn-mcp-step-15-settings` (`c504bbdefb01401993c1092ff9b7a544`).
- Queues created: `learn-mcp-step-15-events`, `learn-mcp-step-15-events-dlq`, `learn-mcp-step-15-order-imports`, `learn-mcp-step-15-order-imports-dlq`.
- Hyperdrive `learn-mcp-step-15` (`0f3794465bc74295960e157c4705ceb9`), caching disabled, connector role `step15_connector`.
- Neon (second account, the one behind `step14`): database `step15`, migrations `0001`-`0011` applied (incl. `0010_events`), least-privilege grants for `step15_connector`, RLS verified (0 orders visible without a tenant). No new branch was needed (the project is at its 10-branch free-plan limit).
- Once the email is verified: `npx wrangler deploy`, then set `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` secrets and record the live URL here.
- Deployed 2026-12-09: `learn-mcp-step-15` at https://learn-mcp-step-15.learn-mcp-step-14.workers.dev (latest version `10e1b1f4-c1f8-4326-9e85-885187eb7847`). Secrets `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` set; `wrangler.jsonc` also got the `"alias": { "zod/v4": "zod" }` fix (deploy failed with `ZodLazy is not a constructor`, code 10021, without it).
- OAuth frontend pages (`/sign-in`, `/sign-up`, `/consent`, `/select-company`) ported from step 13 into this step (they were missing, so the ChatGPT connector got 404 on `/sign-in`). `test/oauth-pages.node.test.ts`: 16 passed.
- Live checks: `GET`/`POST /mcp` -> **401** OAuth challenge; `/.well-known/oauth-protected-resource/mcp` -> **200**; `/sign-in`, `/sign-up`, `/consent`, `/select-company` -> **200**.
- Still to do: project defence recording; screenshots added 2026-12-09 (`claude.png`, `claude1.png`, `chatgpt.png`, `chatgpt1.png`).

## Live event verification (2026-12-09)

- Created two orders through the connector for the signed-in company (`ord_46b5be97...`, `ord_c6ccb308...`, $19.99 each).
- `list_recent_events` returned 3 events after the queue consumer ran: `order.created` x2 and `sales.threshold_reached` x1, all with distinct `eventId`s (no duplicates).
- The threshold event (`sales.threshold_reached:BhiN...:2026-12:10`) fired only on the first order; the second order did not send it again, so monthly suppression works.
- Note: the outbox drains asynchronously after COMMIT (queue `max_batch_timeout` 30s), so an event check made immediately after `create_order` can be empty. Re-check after the consumer runs.
- Redeploy 2026-12-09 (version `a655a0a5-ca52-4a82-b7b3-9b3af3273384`): `list_recent_events` returned only the text "3 event(s)." in clients that display `content` but not `structuredContent`. The text reply now lists every event (name, eventId, timestamp, payload); `test/events-tools.node.test.ts` covers it (3 tests).

## Reflection

- What I learned: how the MCP Events extension works end to end - events are written to an outbox in the same transaction as the order, delivered through a queue so a slow client never blocks the tool, subscriptions live per user in a Durable Object, and every event has an ID so a duplicate delivery is harmless.
- What was hard and how I got past it: the events did not appear at first. I learned the consumer drains asynchronously (I was checking too early), and that some clients show only the tool's text and not its structured content - so I made the text reply list the events and re-checked after the queue had run.
- What I will learn next on my own: webhook delivery with signature verification, and how events can drive tasks and widgets inside an agent workflow.
