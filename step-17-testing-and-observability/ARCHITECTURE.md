# Architecture — Step 17

Stockroom's sales MCP server on Cloudflare Workers + Neon Postgres, **one tenant per request**, verified-token
identity, defence-in-depth. The boundaries below are not aspirational: `scripts/check-architecture.sh` mechanically
enforces them (CI runs it on every push) and **fails any change that crosses one**. A change that needs to alter a
rule must change the rule and this document *and* `check-architecture.sh` together, reviewed as a separate change —
never smuggled in with the code it governs.

## Modules

```
src/
  index.ts                 fetch handler; one McpServer per request; instruments logging; auth; routing
  auth/                    Better Auth + caller resolution; membership re-checked on EVERY request
  tenant/                  TENANT MODULE: tenant context, tenant-scoped names, and db.ts (ONLY transaction opener)
    tenant.ts              TenantContext; tenantKey/tenantSettingsKey; tenantObjectName; tenantEnvelope; getCurrentMember
    db.ts                  pg driver; connectPg/connectHyperdrive; forTenant (ONLY BEGIN/COMMIT/ROLLBACK + set_config)
    router.ts              tenant router: shared vs enterprise Hyperdrive (tenant identity never from input)
  sales/                   sales TOOLS + SQL; never import the driver; sales/db.ts re-exports src/tenant/db.ts
  tools/                   company tools; never import the driver
  events/                  transactional outbox, queue adapters, consumer, webhooks, subscriptions (spans added)
  orders/                  order import pipeline: message validation, membership re-check, idempotent writeOnce
  durable-objects.ts       per-user Durable Object tools; DO name ONLY via tenantObjectName
  user-state.ts            UserState Durable Object (drafts, rate limits, subscriptions); names sanitized
  observability/           structured JSON logging + custom spans (withSpan); no secrets/PII; instrumentServer
  widgets.ts               MCP Apps ui:// resources; no tenant data
  skills.ts                Skills over MCP; per-company skills are DATA; membership re-checked; cache private
src/sales/db.ts            compatibility re-export of src/tenant/db.ts (does NOT import pg, does NOT open txns)
test/                      unit + integration + cross-tenant isolation; test/tenancy; *.node.test.ts vs *.workers
scripts/                   check-architecture.sh + check-tool-schemas.awk; eval/embed scripts
evals/                     Step 17 Claude-API evals (prompts.json + run-evals.mjs); results NOT yet run
.github/workflows/ci.yml   CI: typecheck + tests + check-architecture on every push
```

## Boundaries (hard rules; enforced where mechanically checkable)

1. **Only the tenant module opens a transaction and sets the tenant.**
   `src/tenant/db.ts` `forTenant(ctx, fn)` is the ONLY place `BEGIN`/`COMMIT`/`ROLLBACK` are issued and the ONLY
   place `set_config('app.tenant_id', $1, true)` is called. Tenant is transaction-local (`true`), value is a bound
   parameter, set from the verified `orgId`, never interpolated; any error → `ROLLBACK`; pooled connections can't
   leak a tenant. `forTenant` **fails closed** on empty `orgId`. Tools and all other modules call `forTenant`; they
   never begin/commit transactions. (Checks R2, R3. `src/sales/db.ts` only re-exports.)
2. **Tools never import the database driver.**
   `pg` is imported ONLY in `src/tenant/db.ts`. No tool, event, order, auth, observability, or test-in-`src` module
   imports `pg`, `new Client(...)`, `connectPg`, or a connection string. Tools receive a `SqlClient`/`TxQueryable`
   inside `forTenant`. No connection string is read or logged by tools. (Check R1.)
3. **KV keys are built only via tenant helpers.**
   `SETTINGS_KV` keys come only from `tenantKey` / `tenantSettingsKey` / `tenantKeyPrefix` / `tenantNoteKey`, which
   prefix `org:<orgId>:`, sanitize segments (`seg()` rejects `:`/`/`/`..`/etc.), and can't escape the company. No
   string-literal KV key. (Check R4.)
4. **Durable Object names are built only via tenant helpers.**
   `DURABLE_OBJECT.idFromName(...)` receives only `tenantObjectName(ctx, ...)`
   (`org:<orgId>:user:<userId>[:name]`, sanitized). No string-literal name; no org/user from tool input. (Check R5.)
5. **No org/user identity in tool input.**
   No tool input schema contains `org_id`, `orgId`, `organization`, `organizationId`, `organization_id`, `org`,
   `user_id`, `userId`, `user`, `tenant`, `tenant_id`, `tenantId`, `company_id`, `companyId`. `orgId`/`userId` come
   ONLY from the verified token; membership + role are re-checked against D1 before consequential actions; admin
   checks re-read the DB. `.strict()` schemas reject unknown keys. (Check R6.)
6. **Tenant identity comes only from the verified token.** `Caller`/`TenantContext` are built once per request from
   verified claims + DB membership; never from tool arguments, request body, queue payload, KV, or file contents.
   Background work carries a `TenantEnvelope { orgId, userId, requestId }`, re-validated, membership re-checked
   before each consequential action; cross-org messages are dropped. Org-switching requires reconnect + membership.
7. **No secrets/PII in logs.** Structured tool-call logs are a fixed allow-list (tool, opaque user id, opaque org
   id, request id, duration, result, error type); never arguments, results, tokens, keys, connection strings,
   cookies, emails, names, or customer data. `scrub()` redacts. See `OBSERVABILITY.md`.
8. **SQL is fixed + parameterized + org-scoped.** No model-supplied SQL; every business query filters `org_id`
   AND relies on FORCE RLS `app.tenant_id`; `query-check` tests assert org-scoping; connector role has no BYPASSRLS;
   Hyperdrive query caching is off. Unknown `org_id`/`user_id` keys are rejected.
9. **Cross-tenant tests prove isolation.** `test/tenancy` + `test/isolation/*` keep passing; real-Postgres tests
   are DB-gated (skip when no Postgres); a cross-tenant leak fails.
10. **Required layout exists.** The folders in `## Modules` above must exist. (Check R0.)

## Enforcement

`scripts/check-architecture.sh` (bash + grep + awk; **no Node dependency**):

- **R0** required folders exist; **fails (not passes) if a folder is missing**; **fails if a search fails**
  (grep exit ≥ 2, unreadable dir, `find` error, missing checker file).
- **R1** `pg` only in `src/tenant/`. **R2** BEGIN/COMMIT/ROLLBACK only in `src/tenant/`. **R3** `set_config(...)`
  only in `src/tenant/`. **R4** no string-literal KV key. **R5** no string-literal `idFromName`. **R6** no identity
  key in any `inputSchema` (`scripts/check-tool-schemas.awk`).
- Violations print `ARCHITECTURE VIOLATION [rule=...] <file>:<line> ...` naming **rule + file + line**; exit 1.
- Comment lines (`//`, `*`, `/*`) are filtered best-effort.

### Enforcement limits (what check-architecture.sh CANNOT catch)

It is a **textual** scan, not type-aware static analysis. It will NOT catch: aliased imports (`import pg as db`),
re-exports through an intermediate module, `createRequire`, computed member access (`obj["qu"+"ery"]`), dynamic
`import(expr)` with a runtime string, SQL assembled at runtime, a KV/DO key built by concatenation that still
mis-builds a tenant path, an input schema constructed programmatically at runtime, identity smuggled inside a nested
`z.record`, a query inside `forTenant` that forgets `org_id`, or anything about runtime behaviour. `.strict()`
schemas, parameterized org-scoped SQL, **forced row-level security**, connector-role least privilege, runtime
membership re-checks, the query-check + cross-tenant + two-user tests, and code review are the real backstops; the
script is a tripwire for the commonest drift, not a proof. See `scripts/check-architecture.sh` header.

## Step-18 extension point

`.github/workflows/ci.yml` runs `npm run check-architecture` on every push. Step 18 (deploy-and-test) can add a
`deploy`/`staging` job, live cross-client checks, and eval (`npm run evals`, needs `ANTHROPIC_API_KEY`) after the
architecture + test jobs pass; no change to the rules here is required.
