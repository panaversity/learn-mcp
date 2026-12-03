# Step 16 notes: Security Hardening

## What this step actually built

Step 16 didn't change the server's architecture — it reviewed everything from steps 1–15 against
the MCP-specific threats in `AGENTS.md` and this step's own README, and added one new real
mechanism: an HMAC-sealed, multi-round-trip confirmation for `remove_member`, using the SDK's own
`createRequestStateCodec`/`inputRequired`/`requestState.verify` support. The full threat model,
every risk considered, its fix (or the honest decision not to fix it), and the test proving each
one, is in `SECURITY.md` — this file is the build log and the gotchas, not a duplicate of that.

## The real SDK-support finding

Steps 14 (Tasks) and 15 (Events) both found that `@modelcontextprotocol/server@2.4.0` ships the
*wire types* for those extensions but no server-side runtime for them — both were hand-registered
as custom protocol methods via `server.server.setRequestHandler`. This step's own build prompt
pointed at a third mechanism — sealed `requestState` for elicitation confirmations — expecting the
same kind of gap. It isn't one: `createRequestStateCodec`, `inputRequired`, `acceptedContent` and
`ServerOptions.requestState.verify` are all real, current (2026-07-28), fully-typed SDK exports,
confirmed by reading the shipped `.d.mts` and `.mjs`, not assumed from AGENTS.md's own description
of the pattern (which turned out to match the real API almost exactly).

## A real bug this caught before it shipped

`createRequestStateCodec`'s `mint(payload, ctx?)` **throws a `TypeError`** if `ctx` is omitted
while a `bind` callback is configured (`node_modules/@modelcontextprotocol/server/dist/index.mjs`,
`mint()`: `if (bind !== void 0) { if (ctx === void 0) throw new TypeError(...) }`). The first draft
of `src/confirm.ts` called `getConfirmCodec().mint({ tool: toolName, argsHash })` with no second
argument — it would have thrown on every single call to `remove_member`, confirmed or not, the
moment it actually ran. This was caught by writing `test/confirm.test.ts` and running it for real,
not by reading the types alone (`tsc --noEmit` didn't catch it either — `ctx` is typed optional,
so the omission type-checked cleanly and only failed at runtime). Fixed by threading
`requireConfirmation`'s own `mcpCtx` parameter through to `mint()` — the `bind` callback ignores
its `ctx` argument entirely in favor of `getTenantContext()` (the course's own `AsyncLocalStorage`
bridge, same pattern `tasks/get` and `subscriptions/listen` already use), so any real
`ServerContext` satisfies the runtime check; constructing a second one would have been pointless.

A second, smaller mismatch the same test run caught: `acceptedContent`'s actual wire shape for an
accepted elicitation response is `{ action: "accept", content: {...} }` (confirmed by reading
`inputResponse()`'s real implementation), not the flatter `{ confirmed: true }` the first draft of
the test assumed. `src/confirm.ts` itself was already correct here (it calls `acceptedContent`
the right way); only the test's fake `inputResponses` needed the real shape.

## What's genuinely new in `src/confirm.ts` / `src/index.ts`

- `requireConfirmation(mcpCtx, toolName, args, message)`: the single call site every destructive
  tool's handler would use (currently just `remove_member`). Returns `null` to mean "proceed",
  or an `inputRequired()` result to mean "ask first" — mirrors `enforceRateLimit`'s existing
  two-line shape on purpose, so the two checks read the same way at every call site.
- `verifyConfirmRequestState`, wired into `McpServer`'s own `requestState.verify` option
  (`new McpServer({...}, { requestState: { verify: verifyConfirmRequestState } })` — note the
  **two-argument** constructor; `McpServer(serverInfo, options)`, not one merged object, which
  the first draft got wrong and `tsc` caught immediately).
- The confirmation is bound to company, user, exact tool name, and a SHA-256 hash of the exact
  arguments, with a 300-second expiry — all enforced by the SDK's own verify hook before
  `remove_member`'s handler, or `requireConfirmation`'s own payload check, ever runs.

## Honest gaps (see `SECURITY.md` for the full reasoning)

- **No two-call fallback for clients without elicitation support.** `remove_member` can't be
  confirmed at all from such a client today. This is a real, acknowledged gap against the step's
  own checklist, not fixed in this pass.
- **`bulk_import_orders` and `add_policy_document`** — both named in this step's build prompt as
  destructive/irreversible candidates — were not given the same confirmation treatment. Tracked
  as open, not done.
- **`clear_draft`** was deliberately left unconfirmed despite `destructiveHint: true`: it only
  discards the *caller's own*, not-yet-submitted draft, which is low-stakes and trivially
  rebuildable. A judgment call, documented rather than silently skipped.

## Test results

- `test/confirm.test.ts` (6 tests, all passing, no live database): proves the sealed
  `requestState` actually enforces what `SECURITY.md` claims — a fresh call asks first; a
  confirmation for different arguments doesn't carry over; a confirmation minted in one company,
  or by a different user in the same company, is refused by `verifyConfirmRequestState` itself
  (not just by `requireConfirmation`'s own payload check); an expired confirmation is refused;
  and the matching case actually proceeds.
- `test/injection.test.ts` (3 tests, all passing, no live database): an injected instruction
  survives `splitIntoPassages`/`replacePolicyDocument` as inert, byte-for-byte data, and the same
  string used as a `customerName` is rejected by `createOrder`'s catalog check.
- `scripts/check-secrets.sh` (run manually, confirmed passing — not reachable by `npm test` in
  this sandbox; see below): no committed source contains either secret's literal local value or
  a `??` fallback default for either name.
- **Pre-existing, unrelated to this step, now confirmed against the real step-16 branch (not just
  the sandbox)**: `test/auth.test.ts` passes cleanly for real (own-company member listing, and a
  non-admin correctly refused). `test/tenancy.test.ts` and `test/skills.test.ts` fail with
  `TestTimeoutError`/`HookTimeoutError` and `TypeError: This socket has been closed`, even when run
  in isolation (one file alone, not as part of the full suite) — ruling out "too many files open
  at once" as the cause. Both files are unchanged from step 15 and open many direct, non-pooled
  `pg.Client` connections in quick succession (one per `forTenant` call, and these files make many
  per test); the most likely explanation is the free-tier Neon branch's own connection or compute
  limits, not anything this step changed. One run of `tenancy.test.ts` alone did pass its
  previously-failing "a removed member loses access on their very next call" test, which fits
  connection pressure (intermittent) better than a deterministic bug. Not root-caused further in
  this session under time pressure; tracked as an open item, not silently claimed as passing.

## ChatGPT testing

Deferred to the end-of-course batch pass, per the standing instruction given partway through step
14 ("we did all the testings of chatgpt in the end, move forward now"). Not tested in ChatGPT for
this step specifically; this is a known, acknowledged gap carried forward from every step since.

## Deployment and the live test that was actually run

Infra provisioned for real: Hyperdrive `learn-mcp-step-16` (`0b40d2906171462fa2e2da7e9bc1c3f5`) and
`learn-mcp-step-16-enterprise` (`c0c8a1f458ef43c09e1633379acf0b32`) — freed by deleting step-10's
two configs, which already pointed at a Neon branch deleted in the earlier incident, so nothing
live was lost. KV namespace `learn-mcp-step-16-settings` (`42ac1df1f6c64be8be7a3804445a4596`).
Deployed to `https://learn-mcp-step-16.maryamfaizan-mcp.workers.dev`, `BETTER_AUTH_SECRET` and
`REQUEST_STATE_HMAC_KEY` both set as real Wrangler secrets, redeployed so they took effect.

Connected to the live server through a real MCP client in this session (after the connector took
a few retries to register — consistent with earlier steps' "session connector availability lag").
`list_company_members` against the real company showed exactly one member (the signed-in admin).
Called `remove_member` with a made-up email to probe the confirmation path live: it returned
`"confirmation-flow-test@example.com is not a member of your company."` **before** reaching the
confirmation step — reading the deployed source confirmed why: the handler's real order is role
check → membership lookup (a real D1 query) → self-check → *then* `requireConfirmation`. That's a
sensible order (never ask the user to confirm removing someone who was never a member), but it
means the confirmation step can't be reached live without a second real member account, and this
session had none to invite (inviting requires someone who has already signed in to this server at
least once, and no second test account was available here).

**Honest status**: the confirmation round-trip's correctness is proven by `test/confirm.test.ts`
against the real `createRequestStateCodec`/`requireConfirmation`/`verifyConfirmRequestState`
functions (strong evidence — same code the deployed handler calls), and the live connection proved
the deployed server runs this exact code path up to the membership check. A full live elicitation
round trip through a real client, actually removing a real second member, was not performed in
this session. If you want to close that gap, invite a second account you control, then run
`remove_member` against it for real.

## Tagging

Not yet tagged `step-16-done` as of this note — tag and push once you're satisfied with the above.

## Reflection (write in your own words)

- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:
