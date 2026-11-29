# Tenancy decision record: Stockroom sales assistant (step 07)

> Draft. Replace every `[FILL]` after you have built and tested the step, then delete this line.

## 1. Context

Stockroom signs many small distributors on a shared plan and one large retailer that insists on its own database and its own sign-in. One deployed Worker (`learn-mcp-step-07`) has to serve all of them. A single leak between two companies would end Stockroom's business, so isolation is designed first and tested last.

## 2. The three isolation models

| | Shared schema + row-level security (pool) | Schema per tenant (bridge) | Database per tenant (silo) |
|---|---|---|---|
| How data is kept apart | Every row carries `org_id`. A policy on `app.tenant_id` filters reads and checks writes. | One schema per company inside one database. | One database (or Neon project) per company. |
| Strength of isolation | Strong if every policy is right and the app role cannot bypass it. One forgotten policy is a leak. | Medium. Depends on grants and `search_path`, which is fragile with pooled connections. | Strongest. Separate credentials and separate data. |
| Cost | Lowest. | Medium. | Highest. |
| Migrations | Run once. | Run once per schema. | Run once per database. |
| Noisy neighbour | Highest risk. Everyone shares tables and compute. | Same compute, same risk. | Lowest, if the database has its own compute. |
| Restore one company | Hard. Backups cover everyone. | Awkward. | Easy. Restore that database. |
| Compliance and data residency | Fine for most clients. | Fine for most clients. | Best for strict clients. |
| Time to onboard a company | Instant (one row). | Minutes (create and migrate a schema). | Slowest (create, migrate, connect). |

## 3. Decision

- **Most companies (shared tier):** shared tables with row-level security. It is the cheapest, onboarding is instant, and migrations run once. The risk (a missing policy) is covered by forced RLS on every business table and by the cross-tenant tests in section 7.
- **Enterprise companies (enterprise tier):** a dedicated Neon database behind the same tenant router. The tier of each company is stored in a `tenants` table (`org_id`, `tier`, database binding name).
- **Schema per tenant:** rejected. It has the migration cost of a database per tenant and the isolation weakness of shared tables, and `search_path` is easy to get wrong behind a connection pool.

Limit of this setup: in this bootcamp the enterprise database is a second database on the same Neon branch, so it is separated by credentials and data, but it shares compute with the shared tier. A real client that needs compute isolation or data residency would get its own Neon project or region. [FILL: say here if you did something different]

## 4. Where the tenant comes from

- The company comes only from the verified token. The user picks it when they connect, and a token speaks for one company for its whole life. To work in another company, the user reconnects.
- On every request the server checks in the auth database that the user is still a member of that company and reads the user's current role. A removed member or a demoted admin loses access on the next call.
- No tool, resource or prompt accepts a company ID or user ID as input.
- Tenant-scoped helpers: `tenantKey()` for KV keys (`org:<orgId>:...`), `tenantObjectName()` for Durable Object names, and a `TenantEnvelope` type (`orgId`, `userId`, `requestId`) for queue messages, Workflow runs, tasks and events in later steps.

## 5. Where this server touches company data

| Surface | Holds company data? | How the company reaches it |
|---|---|---|
| Tools that read or write sales data | Yes (Neon) | The tenant router picks the database, then one transaction sets `app.tenant_id` with `set_config(..., true)`. RLS does the rest. |
| Company settings tools | Yes (Neon and KV) | Settings live in Neon under RLS and are cached in KV under `org:<orgId>:settings`. The cache entry is cleared on update. |
| Member tools (`invite_member`, `remove_member`, `list_company_members`) | Yes (D1 auth data) | Company from the token, admin role re-checked on every call. |
| Resources and prompts | None registered in this step | If added later, they must take the tenant context the same way as tools. |
| Hyperdrive | Pools connections | Query caching is off, because a cached result is keyed by the SQL and not by the company. |
| Logs | Must not hold company rows | Log fields start with the company ID. No row contents are logged. |
| Background work (later steps) | Later | Carries a `TenantEnvelope` and re-checks membership before each consequential action. |

## 6. Risks and how each is covered

| Risk | Cover |
|---|---|
| A query forgets its `WHERE org_id = ...` | Forced RLS with `USING` and `WITH CHECK` on every business table. |
| A pooled connection keeps the last company | `set_config(..., true)` is local to one transaction. |
| The app role bypasses RLS | The Worker connects as `stockroom_app`, which is not the table owner and has no `BYPASSRLS`. The owner role runs migrations only. |
| A guessed ID reveals another company's row | Same "not found" message whether the row never existed or belongs to someone else. |
| A KV key collides across companies | Every key starts with `org:<orgId>:` and is built by one helper. |
| A removed member's token still works | Membership and role are re-read from the database on every request. |
| Hyperdrive serves a cached answer to the wrong company | Caching is disabled on every Hyperdrive config used by this server. |

## 7. Test results

Run `npm test`, then fill this table from the real output. A test passes only when the attempt fails.

| Attempt (acting as company A, against company B) | Expected | Result |
|---|---|---|
| Guess an order ID that belongs to company B | Refused or "not found" | [FILL] |
| Read company B's KV settings key | Not found | [FILL] |
| Run a query with its `WHERE` clause removed | RLS still returns only company A's rows | [FILL] |
| Write a row for company B | Refused by `WITH CHECK` | [FILL] |
| Query with no company set | Zero rows | [FILL] |
| Switch to a company A does not belong to | Refused | [FILL] |
| Use a removed member's access | Refused on the next call | [FILL] |
| A member calls an admin-only tool | Forbidden | [FILL] |
| Same checks for the dedicated (enterprise) company | Same results | [FILL] |

Total: [FILL: N tests passed, 0 failed]. Shared-tier company covered: [FILL: yes/no]. Dedicated-tier company covered: [FILL: yes/no].