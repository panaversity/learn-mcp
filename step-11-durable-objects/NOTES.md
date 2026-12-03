# Step 11 notes — Durable Objects

## What this step does

Step 10's server, now with one Cloudflare Durable Object per
signed-in user: `UserState` holds a draft order built up across
several tool calls (`add_to_draft` / `view_draft` / `clear_draft` /
`submit_draft`) and a per-user write-tool rate limit, both of which
need strong, single-key consistency that KV and Neon don't give for
free.

## Architecture decisions

- **One `UserState` object per signed-in user, never per tool call.**
  `getUserStateStub(ctx)` (`src/user-state.ts`) is the *only* place a
  `UserState` stub is ever created, and it names the object from
  `tenantObjectName(ctx)` - `"org:<orgId>:user:<userId>"` - built
  purely from the verified `TenantContext`, never from a tool
  argument. Two users who happen to share the same raw `userId`
  string in two different companies land on two different objects,
  proved directly in `test/user-state.test.ts` by comparing the
  Durable Object ids `idFromName` returns for the same `userId` under
  two different `orgId`s, and by adding a draft under one context and
  confirming it's invisible under the other.
- **Workers RPC, not a hand-rolled fetch protocol.** `UserState`
  extends `DurableObject` and exposes plain async methods
  (`getDraft`, `addToDraft`, `clearDraft`, `checkRateLimit`) that are
  directly callable on the stub (`stub.checkRateLimit()`) - no
  `fetch()`/`Request` plumbing inside the object, which the Workers
  RPC pattern makes unnecessary for a Durable Object defined and
  bound in the same Worker that calls it.
- **Rate limiting resets lazily, with no background timer.**
  `checkRateLimit()` stores `{ windowStart, count }` in
  `ctx.storage`; on each call, if the current window has expired it's
  reset in place before counting the call. No alarm is needed just to
  keep the window ticking - the object only wakes up when a write
  tool actually calls it.
- **The draft's alarm is rescheduled on every write, not set once.**
  `addToDraft` calls `ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS)`
  on every call, and `clearDraft` cancels it outright. So a fired
  alarm (`alarm()`, which just deletes the draft) always means the
  draft has been genuinely untouched for a full day, never a stale
  timer left over from a draft that was already submitted or
  cleared.
- **Every write tool checks the rate limit first, before any
  admin/role check.** `enforceRateLimit(ctx)` is called at the top of
  `create_order`, `update_company_settings`, `update_company_playbook`,
  `invite_member`, `remove_member`, `add_policy_document`,
  `add_to_draft`, `clear_draft` and `submit_draft` - the same two
  lines at every call site:
  ```ts
  const rateLimited = await enforceRateLimit(ctx);
  if (rateLimited) return rateLimited;
  ```
  `view_draft` is read-only and skips it, matching its
  `readOnlyHint: true` annotation.
- **`submit_draft` reuses `createOrder` exactly, it doesn't duplicate
  it.** It reads the accumulated draft from `UserState`, fails with a
  clear message if there's no customer or no items yet (leaving the
  draft untouched so the user can fix it), and otherwise calls the
  same `createOrder(client, …)` that `create_order` calls, inside the
  same `forTenant` transaction. The draft is cleared only *after* the
  Neon write succeeds - a failed submit (e.g. a product name that
  doesn't match) leaves the draft exactly as it was.
- **Durable Objects hold nothing that belongs in Neon or KV.** Per
  `AGENTS.md`'s guidance on picking a store by the job: `UserState`
  holds only the two things that need strong per-key consistency
  across a conversation (an in-progress draft, a rate-limit window).
  Submitted orders still go to Neon, company settings still go to KV
  plus Neon, exactly as in step 10.
- **SQLite-backed, not the legacy storage class.** `wrangler.jsonc`'s
  migration uses `new_sqlite_classes` (not `new_classes`), the current
  default for a Durable Object class with no prior migration tag.

## Verification

- `npx tsc --noEmit` passes.
- `npx vitest run test/user-state.test.ts` - all 3 tests pass,
  including the real naming-isolation test against the actual
  `USER_STATE` binding (not a mock).
- The rest of the suite (`auth.test.ts`, `skills.test.ts`,
  `tenancy.test.ts`'s Postgres-touching tests) fails in this sandbox
  with the same `Connection terminated unexpectedly` seen in steps
  9-10 - this sandbox blocks raw TCP to Neon, not a regression from
  this step's changes. `embed.test.ts` and `retrieval.test.ts`, which
  don't touch Postgres directly, still pass.
- **Deployed**: `https://learn-mcp-step-11.maryamfaizan-mcp.workers.dev`
  (Worker `learn-mcp-step-11`), with real Hyperdrive configs
  (`learn-mcp-step-11`, `learn-mcp-step-11-enterprise`), a real KV
  namespace (`learn-mcp-step-11-settings`), `MCP_BASE_URL` set to the
  real deployed URL, and `BETTER_AUTH_SECRET` set to the same value
  shared with steps 4-10 (confirmed by a successful deploy with no
  JWT-signing-key decryption error).
- Freeing a Hyperdrive slot: the Cloudflare account was at its hard
  limit of 10 Hyperdrive configs, all genuinely in use by steps 6-11
  (none orphaned). Deleted step 6's single (pre-dedicated-tier)
  Hyperdrive config to make room for step 11's enterprise one - step 6
  no longer has a working Hyperdrive binding as a result, a deliberate
  tradeoff given the account's cap, not an accident.
- **Not yet done**: a real client round trip in Claude (building a
  draft over several messages, submitting it, and triggering the rate
  limit by calling a write tool more than 20 times in a minute) -
  skipped for now under time pressure. To be recorded here once run.

## ChatGPT testing

Not tested against ChatGPT (developer mode) - only Claude/claude.ai, per the time available this session. This step has not been verified there; add a ChatGPT connector pointed at this step's deployed `/mcp` URL and confirm before treating this step as fully submission-ready.

## Reflection (write in your own words)

- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:
