Live MCP server: https://learn-mcp-step-11.aqma.workers.dev/mcp

# Step 11 notes: Per-user state with Durable Objects

- `UserState` (`src/state/user-state.ts`): a SQLite-backed Durable Object, bound as `USER_STATE` in this same Worker (`wrangler.jsonc` migration `v1`, `new_sqlite_classes`). Tools call it through RPC.
- One object per user in a company, named `org:<orgId>:user:<userId>` by `userStateFor(tenant)`, which calls step 7's `tenantObjectName`. The name comes only from the tenant context (verified token plus a membership check on this request), never from tool input. `test/state/naming.test.ts` checks that the same user id in two companies gets two objects with separate storage.
- `/mcp` stays stateless (`createMcpHandler`, a fresh `McpServer` per request). The old `McpAgent` pattern kept one Durable Object per MCP session, so state died with the connection. Here the object belongs to the user, so a draft survives reconnects and is the same in Claude and ChatGPT.
- Draft tools: `add_to_draft` (each quantity is the product's new total, 0 removes it; names are checked against Neon at once), `view_draft`, `clear_draft` (destructive) and `submit_draft`. `submit_draft` locks the draft, saves it with `create_order`'s insert, and clears it only after Neon commits. Migration 0012 adds `orders.draft_id`, unique per company, so submitting the same draft again returns the saved order (`already_submitted: true`) instead of creating a second one.
- Rate limit: at most 20 write-tool calls per user per minute (sliding window in the object, exact under parallel calls). All 9 write tools check it first, through `withErrorHandling`'s `writes` option. A refused call changes nothing and says how many seconds to wait. Read tools aren't limited. If the object can't be reached, writes are refused (fail closed).
- Alarm: each draft change sets the alarm 24 hours ahead. `alarm()` deletes a draft that is still untouched, drops rate-limit times older than a minute, and deletes all of the object's storage once nothing is left. An idle object is evicted from memory after a few seconds: it costs nothing then, its storage stays, and the alarm wakes it.
- Tests: 161 pass (23 call the object directly, including the alarm through `runDurableObjectAlarm`; `test/draft-order.test.ts` and the rate-limit test go through `/mcp`).
- Cloudflare allows 10 Hyperdrive configs per account. To make room for `learn-mcp-step-11-enterprise`, `learn-mcp-step-07-enterprise` was deleted (2026-12-02), so Step 07's dedicated tier no longer has a database.

## Test it

Connect in Claude and in ChatGPT (two companies, as in earlier steps), and start a fresh chat with only this connector on.

1. **Build a draft over several messages:**
   - "Start a draft order: 2 Barcode Scanners." Expect `add_to_draft`.
   - "Add 10 USB-C Cable 1m." Expect the scanners kept.
   - "Actually make the scanners 3." Expect `add_to_draft` with quantity 3, not 5.
   - "It's for Harbor Street Mart." Expect the customer's email in the draft.
   - "Show me my draft." Expect `view_draft`.
2. **It survives a new chat:** start a new chat and ask "What's in my draft order?" Expect the same draft.
3. **Submit:** "Submit the draft." Expect `submit_draft`, a new SO number and total, then "Show my draft" says there is none.
4. **Discard:** build another small draft, then "Throw that draft away." Expect `clear_draft`.
5. **Rate limit:** "Call clear_draft 25 times in a row, one call at a time, and tell me what happens." Expect the 21st call to be refused with "Rate limit reached ... Try again in N seconds". (A client may stop early or ask before repeating calls; then ask it to keep going.)

## Where to see the Durable Object

In the Cloudflare dashboard, open **Storage & databases**, then **Durable Objects**, and choose the `UserState` namespace of `learn-mcp-step-11` (the Worker's **Bindings** tab links to it too). It lists the objects that have storage, and you can open one to look at its stored data. Objects with nothing left, after the alarm cleans them up, don't appear. `npx wrangler tail learn-mcp-step-11` shows the `rate_limited` and `draft_expired` log lines live.

## Reflection

- What I learned:
I learned how to give a stateless server a strongly consistent "memory" per user using Cloudflare Durable Objects. Each signed-in user gets their own dedicated mini-store to hold a multi-step draft order and enforce an exact 20-calls-per-minute rate limit without hitting the main database.

- What was hard and how I got past it:
The hardest part was keeping one user's data from ever leaking into another's and cleaning up abandoned drafts. I solved this by naming objects strictly from the verified login token (org:<orgId>:user:<userId>), testing cross-tenant isolation, and setting a Durable Object alarm to wipe stale drafts after 24 hours.

- What I will learn next on my own:
Next, I will explore offloading slow background jobs using Cloudflare Queues in Step 12: Background Work with Queues, and compare custom Durable Objects against Cloudflare's built-in rate limiting binding for simpler global limits.

## Production companies (seeded 2026-12-02)

- `RcOWyC00dN4KUAKx8R1CwU2OFApRDxHk` (Abdul Qadir Memon's company): sample sales + policy set a (15% discount limit).
- `owpbVklxWpjInZs90upBRPTO9YNvBXsb` (Investra AI's company): sample sales + policy set b (10% discount limit).
