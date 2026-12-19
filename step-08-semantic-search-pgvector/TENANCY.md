# Tenancy model (Step 07)

## Sources
- Neon, *Multitenancy with Neon* (project-per-user, schema-per-user, shared schema): https://neon.com/docs/guides/multitenancy
- Book 19.7 *Shared tables, or a database per company?*: https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/
- Book 18.10 *Which company is this request for?*: https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/
- Book 18.12 *What can still leak after the token is checked?*: https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/
- Book 19.9/19.11/19.12 (tenant per transaction; per-company config; prove isolation).

## Comparison

| Dimension | Shared schema + RLS (one DB, one table set) | Schema per tenant (one DB, schema per company) | Database per tenant (separate DB; Neon: project per tenant) |
|---|---|---|---|
| What it is | Shared tables; every business row carries `org_id`. | One named schema/table set per company in one DB. | One database per company (Neon recommends project-per-user for strong isolation). |
| Isolation | Logical, row-level. RLS (`USING`/`WITH CHECK` on `current_setting('app.tenant_id', true)`), `FORCE RLS`, connector role without `BYPASSRLS`. Forgotten filter still blocked. | Namespace-level. Guard is `search_path`/schema routing; wrong schema reads wrong company. | Physical DB boundary. Guard is DB/connection routing; wrong connection leaks but blast radius is one DB. |
| Cost | Lowest: one DB/compute, small per-tenant row/index overhead. | Medium: one DB but many table copies; catalog grows. | Highest: per-tenant DB/project/compute; Neon idle projects scale to zero but management/limits multiply. |
| Migrations | Run once. | Fan out per schema; track version per tenant. | Fan out per DB; track version per tenant (automate via API/CI). |
| Noisy neighbours | Highest risk (shared compute/storage). Mitigate with limits/timeouts/pooling/caching rules. | Shared compute/catalog; catalog bloat at scale. | Best isolation: per-tenant compute/storage; one spike doesn't hit others. |
| Backups / restore | Shared PITR; per-tenant restore/export is row-level work. | Dump/restore/drop one schema, but shared DB timeline. | Best: per-tenant PITR/backup/restore/drop. |
| Compliance / residency | Harder for strict isolation/region contracts. | Co-located in one DB/region. | Strongest: dedicated DB/project, region placement, own backup schedule. |
| Ops complexity | Lowest. Needs strict tenant plumbing (RLS, tx-local tenant, tenant-safe keys/logs). | Higher (schema routing + fan-out; Neon cautions for SaaS). | Highest (many DBs/configs), reduced by Neon API/scale-to-zero. |
| Failure/leak mode | App bug blocked by RLS; non-DB surfaces (cache/logs/keys/messages) can still leak. | Wrong schema routing leaks. | Wrong DB routing leaks. |

## Decision (Stockroom)

**Default (most companies, shared plan): shared schema + RLS in one Neon database.**
- Fits many small distributors with same data shape; one migration, lowest cost, fast onboarding.
- DB is final guard even if code forgets a filter. Matches existing step-06 pattern (`org_id`, `forTenant()` tx-local `set_config`, `FORCE RLS`, no-`BYPASSRLS` connector role, Hyperdrive caching off).
- Controls: `org_id` on every business row; RLS on every business table; tenant set only per tx; connector role cannot bypass RLS; no company/user id from tool input; tenant from verified token only; tenant-scoped names for non-DB stores/messages/logs.

**Enterprise tier (large retailer / contractual isolation): dedicated Neon database per tenant (project-per-tenant where appropriate).**
- Fits “own database and own sign-in” requirement. Physical isolation, per-tenant PITR/backup/restore, independent compute, regional placement.
- Same app contract: tenant router selects DB/Hyperdrive by verified tenant; tools never know tier. Migrations run across shared + every dedicated DB. Per-tenant SSO bound to organization.

**Not chosen: schema per tenant.** Weaker than dedicated DB for enterprise isolation, worse than shared+RLS for small-tenant ops/cost; catalog strain at scale.

## Invariants (all tiers)
- Tenant comes only from verified token/DB-checked membership (`resolveTenantContext`), never from tool/resource/prompt input.
- Resolve `{orgId,userId,role,tier}` once per request; re-check membership/role in DB every request.
- Every DB access scoped to tenant; every DB tx sets tenant locally.
- Every stored name/message/event/log record carries tenant (and request/user where relevant).
- Cross-tenant test suite proves isolation; a cross-tenant leak fails the step.

## Company-data touchpoints (current server) and plan

| Place | Touches company data | Current context source | Plan |
|---|---|---|---|
| `src/index.ts` `/mcp` handler | Gates all tool access; picks DB binding. | `requireMcpAuth` -> JWT claims -> `resolveTenantContext` (D1 membership/role check) -> passes tenant + Hyperdrive conn. | Single choke point. Resolve one TenantContext per request (add requestId). Router picks shared/dedicated DB by tenant tier; tools never know tier. |
| `src/auth.ts` | JWT `orgId` claim; creates personal org; D1 users/sessions/members/orgs. | Active org + membership checked at token issue. | Keep token org as hint only; DB re-check every request (done). Add per-org SSO for enterprise. No switch-company tool. |
| `src/tenant.ts` | TenantContext/Envelope, membership/role check, tenant key/object-name helpers, admin member listing. | Verified claims + D1 member row. | Central tenant module; all helpers require verified context, never raw tool IDs. |
| `src/postgres.ts` (`forTenant`) | Opens PG tx, sets `app.tenant_id` locally. | `set_config('app.tenant_id',$1,true)` inside tx. | Keep tx-local set_config. Accept tenant context/target; centralize all DB access. |
| `src/sales-tools.ts` | Reads/writes business tables; admin-only `list_company_members`. | Zod inputs (no org/user/sql); every query via `forTenant(tenant,...)`; role checked for admin tool. | Keep no org/user/SQL inputs. Add tenant/request to logs/audit; confirmations for writes later. |
| `src/sales-queries.ts` | SQL scoped by `org_id`. | Parameterized orgId. | All queries tenant-scoped + via `forTenant`. Opaque cursors remain tenant-bound by DB scope. |
| `src/auth-pages.ts`, `src/cimd-transport.ts` | No business data. | N/A. | No tenant data; keep as-is. |
| MCP resources/prompts | None registered. | N/A. | If added: tenant context required; tenant-owned only; `cacheScope: "private"` for caller-dependent results; no orgId input. |
| KV | Not used (helpers ready). | N/A. | Keys via `tenantKey(ctx,...)`; no raw IDs; per-company config only. |
| Logs (`console.error`) | DB/tool errors. | Error summary only (no secrets/rows). | Add structured `orgId,userId,requestId,tool,outcome`; never log tokens/SQL values/other-tenant data. |
| Scripts (`migrate/seed/check`) | Owner DB migrations/seeding. | `DATABASE_URL` owner conn. | Keep owner creds out of Worker; fan out migrations to shared+dedicated DBs; explicit target per tenant. |
| Tests | Tool/DB/RLS coverage. | Hardcoded org/user; DB RLS matrix exists. | Add/keep cross-tenant MCP suite (A cannot read/write B; removed member rejected; demoted admin denied; org/user args rejected). |
| Future DO/Queues/Workflows/Tasks/Events/skills/billing | Not present. | N/A. | DO names `org:<orgId>:...`; messages carry `TenantEnvelope`; handlers re-check membership/role before consequential action; per-company skills/config/billing scoped by org. |

-------------------------

Show me with EXPLAIN whether a search uses a vector index at this size, add an HNSW index and explain when it starts to matter, and estimate the storage and Workers AI cost per thousand passages. Then deploy and give me prompts to try in Claude and ChatGPT as users of two companies: a policy question in the user's own words, a question the policies don't answer (it must abstain), a product search by meaning, and the same question asked by each company getting each company's own rule.