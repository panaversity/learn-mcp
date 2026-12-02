# Step 12: Background Work with Queues

Live `/mcp` URL: `https://learn-mcp-step-12.taha12ok-mcp.workers.dev/mcp`

Date: 2 December 2026

## What this step adds

A CSV of orders arrives, and the tool answers in a second: the rows go on a
Cloudflare Queue and the Worker's own `queue()` handler writes them to Neon in
the background, fifty rows per message.

| Piece | Where it lives | Why |
| --- | --- | --- |
| `bulk_import_orders` (producer) | `/mcp` tool | Validates the CSV, records the import, queues the rows, returns an import id |
| `get_import_status` (reader) | `/mcp` tool | Rows done, rows failed with reasons, finished or stopped |
| `order-imports` queue | Cloudflare Queues | The work itself, retried at least once |
| `order-imports-dlq` | Cloudflare Queues | Where a message goes after three failed attempts |
| Queue consumer | `queue()` in `src/index.ts` | Same Worker that serves `/mcp` |
| `imports`, `import_rows` | Neon (migration `0006`) | Progress and per-row results, under the same row-level security as every other business table |

The server now registers **22 tools** (20 from step 11 plus these two).

## The message is the tenant envelope, plus rows

```json
{
  "orgId": "…", "orgName": "…", "userId": "…", "requestId": "imp-…",
  "importId": "imp-…", "batch": 0,
  "rows": [{ "row_no": 1, "customer_id": "cust-01", "product_id": "heater-1",
             "quantity": 2, "order_date": null, "error": null }]
}
```

`orgId`, `userId` and `requestId` are the step 7 envelope; `orgName` is only there
so an error message can name the company. Every field comes from the verified
token, never from tool input. The consumer re-checks the envelope before writing:
the import must exist in that company (`org_id = $1`), so a message cannot name a
company it does not belong to.

## Why a retried message cannot duplicate an order

Queues deliver **at least once**, so the same message can arrive twice. Two
mechanisms make that harmless:

1. **A claim before the write.** `import_rows` is keyed by
   `(org_id, import_id, row_no)`. The consumer inserts the row with
   `on conflict do nothing returning row_no`; a second delivery gets no row back
   and skips it. The claim and the order are in the same transaction, so either
   both exist or neither does.
2. **An order id from the database.** `saveOrder` (step 11) generates the id with
   `gen_random_uuid()`, so there is no client-chosen key to collide with.

## One bad row does not lose the batch

Each row runs inside `savepoint import_row`. A missing customer or product throws
`OrderInputError`, which rolls back to that savepoint only, records the row as
`failed` with the reason `list_customers` / `list_products` would fix, and the
rest of the batch still commits.

What retries, and what does not:

- **Recorded, not retried:** bad data (`customer_id`/`product_id` not in this
  company, quantity out of range, bad date). A retry would fail identically.
- **Retried:** the database is unreachable, a statement times out, a policy or
  connection error. The transaction rolls back (claims included, so the resend
  starts clean) and the message is delivered again; after `max_retries: 3` it
  goes to `order-imports-dlq` instead of vanishing.

## Authority at run time

The consumer re-reads the user's membership from the auth database (D1) on every
message, through `recheckMembership` in `src/identity.ts`. If the user is no
longer a member, or their role is not in `IMPORT_ROLES`
(`admin`, `owner`, `member`), the import is marked `refused` with a human
sentence and **no more rows are written**. Later messages of the same import see
`refused` and acknowledge without writing. This is the "removed mid-import" test
the checklist asks for.

## Files

- `src/imports.ts`: the CSV reader (`parseCsv`, `parseImportCsv`), the message
  and row shapes, every fixed SQL statement, `processImportMessage` (the
  consumer's decisions) and `describeImport` (the status text).
- `src/index.ts`: `bulk_import_orders`, `get_import_status`, the `queue()`
  handler, and the producer built from the `IMPORT_QUEUE` binding.
- `src/identity.ts`: `IMPORT_ROLES`, `recheckMembership`.
- `db/migrations/0006_order_imports.sql`: the two tables, row-level security
  forced with `USING` and `WITH CHECK`, grants, `TRUNCATE` revoked.
- `wrangler.jsonc`: `queues.producers` (`IMPORT_QUEUE` → `order-imports`) and
  `queues.consumers` (`max_batch_size: 10`, `max_batch_timeout: 5`,
  `max_retries: 3`, `dead_letter_queue: order-imports-dlq`).
- `test/imports.test.ts` (15 tests): CSV parsing and limits, batching, a
  duplicate delivery writing one order, a malformed row recorded, refusal when
  the membership is gone, refusal for a role that may not import, a message for
  another company skipped, and both tools through the real `/mcp` handler.
- `test/memory-queue.ts`: a test queue that records what a tool sent.

## Deploy (this step's own resources)

```bash
npm install
npm run build:widgets
npm run db:migrate                      # Neon branch step-12: migrations 0001–0006
npx wrangler queues create order-imports
npx wrangler queues create order-imports-dlq
npx wrangler d1 create learn-mcp-step-12-auth
# paste database_id into wrangler.jsonc
npx wrangler d1 migrations apply learn-mcp-step-12-auth --remote
npx wrangler hyperdrive create stockroom-step-12 --connection-string="postgresql://...step-12 pooled..."
# paste id into wrangler.jsonc, then
npx wrangler hyperdrive update <id> --caching-disabled
npx wrangler secret put BETTER_AUTH_SECRET
npm run deploy
```

No new secret: the queue, the dead-letter queue and the consumer ship with the
Worker. Local development also needs the queues created once, because Wrangler's
local runtime reads the same `queues` block.

## Where to see it in Cloudflare

Dashboard → **Workers & Pages** → `learn-mcp-step-12` → **Queues** tab, or
**Storage & Databases → Queues**: `order-imports` shows backlog, message rate and
retries; `order-imports-dlq` shows the messages that failed three times. The
tables are in Neon: `select * from public.imports order by created_at desc` and
`select * from public.import_rows order by row_no`. `wrangler tail` prints one
line per message, for example
`order-imports imp-… batch 0: {"status":"handled","done":48,"failed":2,"finished":true}`.

## Checks run

- `npm run typecheck` — clean (`wrangler types` regenerated: `IMPORT_QUEUE` typed
  as a `Queue` producer).
- `npm test` — **101 tests / 11 files pass**, including the 15 new import tests.
- `npx wrangler deploy --dry-run` — 7495.91 KiB upload, 1457.12 KiB gzipped, with
  `env.IMPORT_QUEUE (order-imports)` listed as a Queue binding.

Not verified from this machine: a real deploy, the consumer running in
Cloudflare, and the flow in Claude/ChatGPT (they need the learner's Cloudflare,
Neon and client accounts).

## Prompts to test in Claude and ChatGPT

1. `Import these orders in the background:` and paste the sample CSV below.
2. `Check the import status.` → `get_import_status`; done and failed counts.
3. `Why did some rows fail?` → the failure reasons (unknown customer, unknown
   product, bad quantity).
4. Ask again a moment later → the counts have moved to finished.
5. `Import them again.` → the new import reports the same failures; no duplicate
   orders appear in `list_orders`.

Sample CSV (run `seed_my_company_data` first so `cust-01` and the products
exist; take real customer ids from `list_customers`):

```csv
row,customer_id,product_id,quantity,order_date
1,cust-01,heater-1,2,2026-01-31
2,cust-02,drill-1,5,2026-02-01
3,cust-99,heater-1,1,2026-02-01
4,cust-01,ladder-1,3,
5,cust-01,heater-1,0,
```

Rows 1–2 succeed, row 3 fails on the unknown customer, row 4 on the unknown
product, and row 5 is rejected by the producer for its quantity.

## Looking ahead: file uploads

The CSV travels as text inside the tool call, so it passes through the model's
context and has to stay small (500 rows / 100,000 characters here). Once clients
support MCP's experimental File Uploads extension, `bulk_import_orders` would
instead ask the server for an upload target, receive a pre-signed URL to
Cloudflare R2 under an `org:<orgId>:` key, and let the client put the file there
directly, so the bytes never enter the model. The tool would then queue the R2
key, and the consumer would stream the object and apply exactly this claim-per-row
logic. Nothing else in this step changes: the queue, the tables and the idempotency
rule stay the same.
