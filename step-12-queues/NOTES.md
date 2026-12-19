https://learn-mcp-step-12.bashartc14.workers.dev/mcp

# Step 12 - Background Work with Queues

## What this step added
- `bulk_import_orders`: checks the CSV header (`order_date,customer_email,product_name,quantity,unit_price`) and limits (1,000 rows, 200 KB), records an import in the `imports` table, splits rows into batches of 50 and sends them to the queue with the step 7 tenant envelope, then returns the import ID at once.
- Queues `learn-mcp-step-12-order-imports` and its dead-letter queue `learn-mcp-step-12-order-imports-dlq`, bound in `cloudflare.config.ts` as producer and consumer (batch size 10, 5 s batch timeout, 3 retries, 30 s retry delay).
- A `queue()` consumer in the same Worker: re-checks the user's current membership and role per message, writes valid orders through the tenant router (RLS), records every row in the `import_rows` ledger (`done` or `failed` with a reason), refuses the import if the user was removed, and marks it completed when all rows are accounted for.
- A DLQ consumer that marks dead-lettered rows failed and closes the import, so it never waits forever.
- `get_import_status`: rows done, rows failed with reasons (summarized when many), and whether the import finished - only for the signed-in user's own imports.
- Retries are idempotent: the order ID is derived from import ID + row number, and orders, order items and ledger entries are written in one transaction with `ON CONFLICT DO NOTHING`.

## Notes and limits
- Reused step 11's D1 auth database, Neon branch and Hyperdrive configs: the free plan's 10 D1 databases were already used up. A new KV namespace (`learn-mcp-step-12-settings`) was created.
- Because D1 is shared with step 11, `BETTER_AUTH_SECRET` must be the same as step 11's: Better Auth stores its JWKS key material in D1, encrypted with the secret, and a different secret made the OAuth token exchange fail ("Claude couldn't finish connecting").
- `compatibilityDate` stays `2026-12-15`: the pinned `@cloudflare/vitest-plugin` bundles a `workerd` that rejects newer dates.
- File uploads: the CSV travels as text through the model's context, so it stays capped. With MCP's File Uploads extension (experimental draft, November 2026), the server would give the client a pre-signed upload target (for example R2 under an `org:<orgId>:` key) and `bulk_import_orders` would take the object key instead of the CSV text.
- Queue backlog: `cf queues metrics get 5305086b6e3d4c3cb0fbd6c9f68ea5d7` (imports) and `cf queues metrics get daa13625c3ee4683b42527418cef9d32` (DLQ).
- Sample file for manual testing: `sample-orders.csv` (3 good rows, 5 bad ones).

## Testing
- Deployed as `learn-mcp-step-12` with the queues above.
- Automated: `npm run typecheck`, `npm test` (58 unit tests) and `npx vitest run --config vitest.db.config.ts test/db/import-consumer.db.test.ts` (5 live-database tests: redelivery, removal mid-import, cross-tenant message, DLQ, status scoping).
- Manual checks in Claude and ChatGPT: screenshots go in this folder as `claude.png` and `chatgpt.png`.

## Reflection
- What I learned: how a queue decouples a fast tool answer from slow work, and that at-least-once delivery means every write must be idempotent - here the import ID plus row number is the key that makes a retried message harmless.
- What was hard and how I got past it: the OAuth connection failed after sharing step 11's D1; I got past it by tracing the flow from the discovery endpoints through D1's OAuth tables to the shared, secret-encrypted key material, and matching the secret.
- What I will learn next on my own: how Workflows (step 13) handle one durable job with ordered steps where a queue handles many independent messages.
