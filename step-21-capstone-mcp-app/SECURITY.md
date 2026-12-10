# Step 21 security notes

This is a code review checklist, not evidence of a production security review. The capstone is not deployed, and the Postgres-backed integration suite has not been run in this environment.

## Assets and trust boundaries

- Company inventory, suppliers, stock movements and purchase orders in Neon.
- User and company identity from the verified Better Auth token and current membership lookup.
- Tool inputs and text fields supplied by a model or end user; treat all of them as untrusted data.
- Cloudflare D1, Hyperdrive, Durable Objects, queues and secrets used by the carried-forward implementation.

## Threats and code controls

| Threat | Control in this implementation | Evidence to run or inspect |
| --- | --- | --- |
| A caller supplies another company's ID | Inventory tool schemas do not accept tenant IDs; `orgId` is captured from the verified caller; `forTenant` sets transaction-local tenant context; every inventory query also filters `org_id`; tables use forced RLS | `test/inventory-tools.node.test.ts`, `test/inventory-rls.node.test.ts`, `test/tenancy/tenancy.node.test.ts`, `test/rls.node.test.ts` |
| A staff member changes stock or creates a purchase order | Write handlers require a manager/admin/owner role before database work | `test/inventory-tools.node.test.ts` checks both write tools deny a member before database access |
| SQL injection through search or reason text | Values are parameterized; search input is bounded and used as a SQL parameter | `test/inventory-tools.node.test.ts`, including the hostile adjustment-reason case |
| A model treats hostile text as an instruction | Adjustment reasons are data; no inventory tool executes them as instructions or logs them | `test/inventory-tools.node.test.ts` checks hostile reason text stays out of SQL text; verify UI output is escaped |
| Partial purchase order writes | `forTenant` wraps the write sequence in one transaction and rolls it back on errors | Add a failure-injection test proving both header and lines roll back |
| Negative stock levels | SQL constraint plus guarded update prevents below-zero stock | Add a real-Postgres constraint test using the inventory migration |
| Secrets leak through source control or errors | Real values belong in Wrangler secrets or ignored `.dev.vars`; error text is generic | Inspect staged file names and values; verify no `.dev.vars` or credentials are committed |

## Before production

Run the complete Node and Workers suites with an isolated test database, apply the inventory migration to a disposable database, test tenant isolation with at least two companies, and review the actual Cloudflare and Neon roles. Record the results only after observing them. Configure the production secret bindings outside GitHub and deploy through staging before production.
