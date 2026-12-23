# Step 06 notes

Live `/mcp` URL: https://learn-mcp-step-06.aqma.workers.dev/mcp

Deployed 2026-12-01 (version 957300bc) on the Neon `step-06` branch, through Hyperdrive config `learn-mcp-step-06` (caching off) as the `stockroom_app` role. Local development uses the `step-06-dev` branch.

## Data matrix and planted bugs (prompt 6)

The data matrix is `test/tenant-matrix.test.ts`, 13 tests in four groups: query check, role check, table matrix (no company, company A, company B, refused writes, one pooled connection reused 40 times) and tool matrix (every tool as A and as B, identical "not found", 20 concurrent pairs). With the clean code all 42 tests in the suite pass on the `step-06-dev` branch.

Each bug was planted on its own, the matrix run, and the bug removed again (2026-12-01):

| Planted bug | How it was planted | What caught it |
| --- | --- | --- |
| 1. A tool query with no `WHERE` clause | Removed `where org_id = $1` from the orders count in `describe_schema` | Query check only. Every behavioural row still passed, because row-level security filtered the query anyway: the database is the second guard, and the query check is what catches the first one failing. |
| 2. A policy without a real `WITH CHECK` | Added a second, permissive policy on `customers`: `for insert to stockroom_app with check (true)`. (A `FOR ALL` policy that simply omits `WITH CHECK` reuses its `USING` expression for writes, so the realistic form of this bug is an extra, looser policy: permissive policies are OR-ed.) | Role check (two policies on `customers`) and table matrix (company A's insert of a row for company B succeeded instead of being refused). |
| 3. A query outside `forTenant` | `list_orders` ran its count on a separate `withDb` connection, with no company set | Query check (a tool importing `db/client`), tool matrix (`total_matching` 0 instead of 364: no company set, so row-level security failed closed) and the concurrency check. |
