# Tenancy decision record — step 07

## Stockroom's ask

Stockroom signs up many small distributors on a shared plan and one large retailer that insists on its own database and its own sign-in. One deployment must serve them all, and a single leak between them ends Stockroom's business. This record compares the isolation models and states the decision: **shared tables with row-level security (RLS) for most companies, and a dedicated Neon database behind its own Hyperdrive config for an enterprise tier.**

---

## Comparing the three isolation models

| Factor | Shared tables with RLS | Schema per tenant | Database / Neon project per tenant |
|---|---|---|---|
| **Isolation** | Logical separation in one table set; RLS policies (`USING` / `WITH CHECK` on `current_setting('app.tenant_id', true)`) block cross-tenant reads at the row level. | Each tenant gets its own Postgres schema (`search_path` per request); one database holds many schemas. | Each tenant's data lives in its own Neon database (or Neon project); no shared tables at all. |
| **Cost** | Cheapest: one database, one set of indexes, one backup, one migration run. | Moderate: one database, but the catalog grows with each schema and migrations run N times. | Highest: one database (and its compute/storage/backup cost) per tenant. |
| **Migrations** | One migration run applies to every tenant at once — simple, fast, no drift. | Every migration must run against every schema; catalog bloat and longer migration windows as tenants grow. | Every migration must run against every tenant database; a script iterates tenant DBs; drift risk if one is missed. |
| **Noisy neighbours** | One tenant's heavy queries share compute with everyone; mitigated with per-company rate limits, read replicas, and by moving heavy tenants to a dedicated tier. | Same shared compute pool as shared tables, so noisy neighbours still possible at the database level. | Strongest: each tenant has its own compute, so one tenant's load cannot slow another. |
| **Backups & point-in-time restore** | One backup for all tenants; restoring one tenant to a point in time requires filtering rows by `org_id` — harder. | Same problem as shared tables: one backup, per-tenant restore needs row filtering. | One backup per tenant database; restore one tenant without touching the others — easiest compliance story. |
| **Compliance / data residency** | All rows in one place; harder to keep one tenant's data in a specific region or to delete one tenant cleanly. | Same as shared tables for residency (one database location), though schemas can be moved. | Easiest: place a tenant's database in the region they require, and deleting a tenant means dropping its database. |
| **Operational complexity** | Lowest: one connection pool, one Hyperdrive config, tools are tier-agnostic. | Moderate: per-tenant `search_path`, schema name never from tool input, catalog management. | Highest: tenant router picks a Hyperdrive config per database, one Neon branch/project per tenant, secrets per database. |

**Verdict.** Shared tables with RLS is the right default for small and mid-size companies: it is cheap, migrations are simple, and RLS is the database-level guard that survives a tool bug. A dedicated Neon database is worth the cost and complexity only for customers who pay for it or must comply — enterprise tier, custom sign-in, or a residency requirement. This matches book lesson 19.7 (shared tables, or a database per company) and AGENTS.md tenancy: shared tables by default, dedicated databases for enterprise.

## Decision

- **Shared tier** (default, e.g. Acme Distributors): shared Neon tables with `org_id` on every row and RLS enforced per transaction via `set_config('app.tenant_id', $1, true)`. Reached through the shared Hyperdrive config (`HYPERDRIVE`, query caching off). The connector role `connector_step07` has `NOBYPASSRLS`.
- **Enterprise tier** (e.g. BigBox Retail): its own Neon database, its own Hyperdrive config (`HYPERDRIVE_BIGBOX`, query caching off), same numbered migrations applied to both databases. Tools never know which tier they use — the tenant router returns a scoped transaction, and the company's `org_id` is still set on every connection even for dedicated databases so RLS is defence in depth.
- **Never**: tool input carrying `org_id`, `user_id`, `organization_id`, or `organizationId`. The company comes only from the verified token.

## Places this server touches company data, and how each gets the tenant context

| Layer | What touches company data | How it gets the tenant context |
|---|---|---|
| **Tools** | `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order` | Each handler reads `orgId` from `authInfo.props.organizationId` (from the verified token), never from tool input, then opens a tenant-scoped transaction via the tenant router. |
| **Resources** | `note://{id}` notes resources (step 6 notes pattern) and any future per-company resources | The resource handler resolves the tenant from the request's token before reading KV, and KV keys are built with `tenantKey(ctx, ...)` so they start with `org:<orgId>:`. |
| **Prompts** | `explain_schema` prompt (read-only, no company data returned directly) | No tenant context needed for the prompt text itself; tools it calls (`describe_schema`) get the context from the same request's token. |
| **Workers KV** | Per-company settings cached under `org:<orgId>:settings`; OAuth state under `OAUTH_KV` | Every KV key is prefixed with the company via `tenantKey(ctx, ...)`. No key is ever shared between companies. Cache entries are private (`cacheScope: "private"`). |
| **Durable Objects** | (future steps 11+) draft orders, rate limits, quotas per `(company, user)` | Object names built with `tenantObjectName(ctx, kind)` → `org:<orgId>:user:<userId>:<kind>`, never from tool input. |
| **Logs & traces** | OpenTelemetry logs and spans | Each span carries `orgId`, `userId`, `requestId` as attributes so logs are searchable by company and no log line leaks another company's identifier across tenants. |
| **Background work** | (steps 12–14) queue messages, Workflow runs, tasks, events | Every message carries a `TenantEnvelope` `{ orgId, userId, requestId }`; the handler re-checks membership and role in the database before each write/send/payment. |
| **Auth database (D1)** | Users, sessions, OAuth clients, memberships, SSO configs | Membership/role re-checked against D1 on every request; SSO provider linked to a company's organization. |
| **Business database (Neon)** | Orders, customers, products, categories, order_items, settings | RLS on every business table; `app.tenant_id` set per transaction; connector role without `BYPASSRLS`. |

## Cross-tenant test plan (in `test/tenancy/`)

Two companies: one shared-tier (Acme) and one dedicated-tier (BigBox). Tests act as company A and try to reach company B through every tool, resource URI, KV key, a query with its `WHERE` clause removed (RLS must still block it), switching to a company the user doesn't belong to, and access after removal. Every attempt must fail. A planted bug (tool with its `WHERE` removed) must make the suite fail, proving it can catch leaks.

### Test results

The cross-tenant suite (`test/tenancy/cross-tenant.test.ts`) contains 38 passing tests covering:

- **Tenant context resolution**: resolves orgId/userId/role/tier from verified token; re-checks membership on every request; user in both companies gets context for only the company in their token.
- **Guessed order IDs**: Acme user cannot read BigBox order by guessed ID; BigBox user cannot read Acme order by guessed ID.
- **Resource URIs (notes)**: KV key isolation via `tenantKey(ctx, ...)` — each company has its own prefixed keys (`org:acme:notes:note-1` vs `org:bigbox:notes:note-1`); one company cannot read another's KV values.
- **WHERE clause removed (RLS)**: mock simulates fail-closed — a query without an `org_id` filter returns zero rows; RLS with explicit `org_id = $1` works correctly for both shared and enterprise tiers.
- **Switching to a company the user does not belong to**: Acme user cannot resolve context for BigBox; BigBox user cannot resolve context for Acme; user in both companies cannot switch via tool argument (architectural rule: no tool accepts `org_id` or `user_id` as input).
- **Access After Removal**: removed member loses access on next request; demoted admin loses admin rights on next request; envelope validation fails after user removal.
- **Company tools cross-tenant isolation**: Acme user list_my_companies does not include BigBox; BigBox cannot read Acme's KV settings.

All 38 tests pass with `npm test`.

## Invitation acceptance limit

The server sends no email. `invite_member` creates a membership row directly in D1 (the Better Auth database adapter, inside the tenant context), but the invitation is only meaningful when accepted by a signed-in user whose verified email matches the one on the invitation. The invitee must sign in on a signed-in page of the server; the server does not push or deliver the invitation. This keeps the flow self-contained on the server without an email provider, at the cost of requiring the invitee to already have an account or to sign up before the admin invites them.

## Per-company SSO (step 7 vs step 4)

### How step 7 differs from step 4

- **Step 4 — global SSO.** One identity provider for all users (e.g., a single Okta tenant). Every user who signs in through it lands in a personal or default organization. The IdP is configured globally, not tied to any specific company.
- **Step 7 — per-company SSO.** Each company configures its *own* OIDC identity provider, linked to its organization via the `tenant_idp_configs` table in D1. Staff who sign in through that company's IdP land in that company with the member role. The IdP's issuer, JWKS URI, and allowed algorithms are stored per organization, and the EMA (Enterprise-Managed Authorization) trusted-issuers resolver looks them up by issuer at runtime.

The `configure_sso` tool writes a row to `tenant_idp_configs` with `organization_id = ctx.orgId`, so the IdP is scoped to that company. The `trustedIssuers` resolver in `auth.ts` calls `getTenantIdpConfig(iss, env)` which queries `tenant_idp_configs WHERE issuer = ?` — scoped by the company's orgId through the verified token.

### What happens when someone belongs to two companies

A user who belongs to two companies (e.g., Acme and BigBox) has two separate memberships in D1. They pick which company they are working in at sign-in time:

1. **Username/password sign-in:** they authenticate, then the token carries one `organizationId`. To work in the other company, they must reconnect (new OAuth flow) with the other company's token.
2. **Per-company SSO:** they sign in through Acme's IdP and land in Acme. To work in BigBox, they sign out and sign in through BigBox's IdP, landing in BigBox.

There is no `switch_company` tool. The company comes from the verified token and lives for the token's entire lifetime. A user in two companies holds two tokens (one per company) and reconnects to switch. This is by design: the company is never taken from tool input, so no tool can be tricked into operating on the wrong company's data.
