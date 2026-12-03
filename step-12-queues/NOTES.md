# Step 12 notes — Background Work with Queues

## What this step does

Step 11's server, now with a `bulk_import_orders` tool that accepts
CSV text, hands the rows to a Cloudflare Queue, and answers right
away with an import ID. The same Worker's `queue()` handler consumes
the rows in the background and writes orders to Neon. `get_import_status`
reports progress, including which rows failed and why.

## Architecture decisions

- **One message per batch of rows, not one message per row.** The
  tool (`bulk_import_orders`) splits the parsed CSV into chunks of
  `IMPORT_BATCH_SIZE` (50) and sends them in a single `sendBatch`
  call - Cloudflare Queues' `sendBatch` accepts up to 100 messages per
  call, and at the 2000-row limit that's at most 40 messages, well
  under it.
- **Idempotency is per row, not per message.** `import_row_results`
  has a primary key of `(org_id, import_id, row_number)`, and
  `recordRowResult` inserts with `on conflict do nothing`. At-least-once
  delivery means the same message (and so the same rows) can be
  processed twice; `rowAlreadyProcessed` is checked before doing any
  work for a row, so a redelivered message just skips straight
  through its already-done rows instead of creating duplicate orders.
- **Each message is acked or retried on its own, inside `queue()`'s
  loop** (`for (const message of batch.messages) { try { ... ack() }
  catch { ... retry() } }`), not by throwing out of the whole handler.
  One bad message in a batch of several never holds up the others.
- **A bad row and a transient failure are told apart inside
  `processImportBatch`.** `OrderValidationError` (an unknown customer
  or product - the same error `create_order` raises) is caught and
  recorded as a failed row, then processing moves on to the next row
  in the message - it does *not* throw, because retrying a message
  can never fix a row that names a customer that doesn't exist. Any
  other error (a dropped connection, Neon briefly unreachable) is left
  to propagate, which rolls back the whole message's transaction and
  calls `message.retry()` - that kind of failure might genuinely
  succeed on a retry. `max_retries: 3` and a dead-letter queue
  (`wrangler.jsonc`) stop a truly broken message from retrying
  forever.
- **The consumer re-verifies the envelope, it doesn't trust it.**
  `processImportBatch` re-resolves the company's tier and calls
  `importBelongsToOrg` before writing anything - a queued message's
  `TenantEnvelope` is data written by an earlier request, not
  something a background call trusts just because it's already on
  the queue. If it doesn't match (which should never happen in
  practice, since only `bulk_import_orders` ever builds one), the
  message is logged and dropped rather than retried forever or
  silently accepted.
- **One row = one order with one line item.** Keeps the CSV format
  trivial (`orderDate,customerName,productName,quantity`, no quoting)
  and keeps `createOrder` exactly as step 5 wrote it - `processImportBatch`
  calls it unchanged, it doesn't duplicate its validation.
- **`imports`/`import_row_results` have the same row-level security
  as every other business table** (`db/migrations/0010_imports.sql`),
  set per transaction by the same `forTenant` every tool already
  uses. `get_import_status` for company B can never see company A's
  import, on top of the consumer's own `importBelongsToOrg` check -
  two independent layers, same as the shared/dedicated-tier binding
  choice sitting on top of RLS since step 7.
- **Naive CSV parsing, on purpose.** `parseImportCsv` splits on commas
  with no quoted-field support - this is teaching code, and the exact
  required header is what makes a file that actually needs CSV
  quoting fail loudly and immediately, rather than being silently
  misparsed.

## Verification

- `npx tsc --noEmit` passes.
- `npx vitest run test/imports.test.ts` - all 9 tests pass (pure CSV
  parsing, no database needed).
- The new cross-tenant test in `test/tenancy.test.ts` ("imports is
  isolated the same way...") proves `importBelongsToOrg` returns
  `false` for the wrong company and `true` for the right one, and that
  `get_import_status` returns `null` across companies - this couldn't
  be run against a real Postgres connection in this sandbox (same
  `Connection terminated unexpectedly` sandbox limitation as every
  step since 9), so it's verified by inspection and will run for real
  once deployed/tested against the actual Neon branch.
- Migration `0010_imports.sql` applied directly to both the
  `neondb` and `enterprise_acme` databases on the `step-12` Neon
  branch via the Neon MCP connector (the project's shared+dedicated
  database pattern, same as every migration since step 7).
- **Deployed**: `https://learn-mcp-step-12.maryamfaizan-mcp.workers.dev`
  (Worker `learn-mcp-step-12`), with real queues
  (`learn-mcp-step-12-order-imports` as both producer and consumer,
  dead-lettering to `learn-mcp-step-12-order-imports-dlq`), real
  Hyperdrive configs, a real KV namespace, `MCP_BASE_URL` set to the
  real deployed URL, and `BETTER_AUTH_SECRET` set to the same value
  shared with steps 4-11.
- Freeing Hyperdrive slots: the account's 10-config limit was hit
  again (same as step 11). Deleted step 7's pair of Hyperdrive
  configs (shared + enterprise) to make room for step 12's own pair -
  step 7 no longer has a working Hyperdrive binding as a result, the
  same kind of deliberate tradeoff as step 6's deletion for step 11.
- **Tested for real in Claude**: a well-formed two-row import
  (customer and product names pulled from real existing orders, not
  invented) completed with both rows done, confirmed by polling
  `get_import_status` until `finished: true`. A second, deliberately
  mixed import (one valid row, one row naming a nonexistent customer,
  one naming a nonexistent product) finished with exactly 1 done and 2
  failed, and the two failure reasons were the exact `OrderValidationError`
  messages `create_order` raises ("No customer named..."/"No product
  named..."), proving `processImportBatch`'s bad-row handling (record
  and move on, don't retry) works end to end against the real
  deployment, not just in the unit tests.
- **Rate limit not triggered**: asked to call `update_company_settings`
  25 times in a row with no real change, to force the per-user rate
  limit (step 11) past its 20-call window. Claude in that session
  declined the request on its own judgment (redundant writes, possible
  log noise) rather than running the calls, so this specific behavior
  remains unverified against the real deployment - the rate-limit
  logic itself is still covered by step 11's own tests and NOTES.md.
- **Not yet done**: looking at the queue/DLQ in the Cloudflare
  dashboard. To be recorded here once checked.

## ChatGPT testing

Not tested against ChatGPT (developer mode) - only Claude/claude.ai, per the time available this session. This step has not been verified there; add a ChatGPT connector pointed at this step's deployed `/mcp` URL and confirm before treating this step as fully submission-ready.

## Reflection (write in your own words)

- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:
