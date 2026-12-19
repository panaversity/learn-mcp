Live /mcp URL: https://learn-mcp-step-06.bashartc14.workers.dev/mcp

# Step 06 Notes

## Resources created for Step 06
- **Worker:** `learn-mcp-step-06` (`cloudflare.config.ts`)
- **D1 auth database:** `learn-mcp-step-06-auth` (`7cc1324c-e394-4f22-8772-3a4fd08bc6bf`)
- **Neon branches:** `step-06` (production, branched from `step-05`) and `step-06-dev` (development, branched from `step-06`)
- **Neon connector role:** `stockroom_connector` (`NOBYPASSRLS`, DML only, no DDL or `TRUNCATE`)
- **Hyperdrive config:** `learn-mcp-step-06-db` (`590f6f8b709543678b378a635c2db682`, direct Neon host, `caching.disabled: true`)

## Row-level security & planted-bug drills (which check catches which bug)

| Planted bug | `test/db/rls-matrix.db.test.ts` (Data Matrix) | `test/query-guard.test.ts` (Query Check) | Why |
| --- | --- | --- | --- |
| **1. Policy `WITH CHECK (true)` on `public.categories`** | **Caught (3 failures)** | Not applicable (SQL migration rule) | Cross-tenant `INSERT` as Company B (and unset-tenant `INSERT`) resolved `rowCount: 1` instead of rejecting, and policy inspection flagged `with_check = "true"`. |
| **2. Tool query outside `forTenant` (`list_orders` using `withPostgresClient`)** | **Caught (1 failure)** | **Caught (1 failure)** | Without `set_config('app.tenant_id', $1, true)`, forced RLS failed closed so `list_orders` returned `[]` instead of `["SO-MATRIX-B-1"]`; static guard also rejected raw `withPostgresClient` in `src/sales-tools.ts`. |
| **3. Tool query missing `org_id = $1` in `WHERE` (`LIST_ORDERS_SQL`)** | **Missed (passed all 4 tests)** | **Caught (1 failure)** | Forced RLS in PostgreSQL still hid Company A's rows from Company B, so the runtime data matrix could not detect the missing `WHERE` predicate; `test/query-guard.test.ts` caught `LIST_ORDERS_SQL is missing org_id filter`. |

## Practice questions
Practice: (add your 15 answers here before opening `<details>`)

## Reflection
- What I learned: (write in your own words)
- What was hard and how I got past it: (write in your own words)
- What I will learn next on my own: (write in your own words)
