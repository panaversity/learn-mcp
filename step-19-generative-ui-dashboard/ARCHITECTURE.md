# Architecture

Step-19 is a multi-tenant MCP server on Cloudflare Workers. This file lists the few boundaries every change must
stay inside; `scripts/check-architecture.sh` enforces the searchable ones in CI on every push (Step 17 pattern).

## Layout

- `src/index.ts` — Worker entrypoint; `/mcp` + Better Auth routes; constructs per-request server; exports `UserState`, `GenerateSalesReport`.
- `src/auth/` — auth (Better Auth OAuth provider), caller/tenant resolution. No app data access for tools.
- `src/tenant/` — **only** place that builds KV keys (`tenantSettingsKey`/`tenantKey`) and Durable Object names (`tenantObjectName`); tenant envelope + membership re-checks.
- `src/sales/` — sales tools; **only `src/sales/db.ts`** opens transactions, imports `pg`, and issues `set_config('app.tenant_id', ...)`; `forTenant` scopes RLS per transaction.
- `src/tenant/router.ts` — per-tenant routing (shared Hyperdrive vs enterprise own binding); reuses `forTenant`.
- `src/tools/` — company tools; never import the DB driver; tenant + admin re-checked server-side; no `orgId`/`userId` in any tool input.
- `src/orders/` — order-import queue producer/consumer logic; idempotent; membership re-checked; no DB driver import.
- `src/events/` — Step-15 event outbox + Queue producer + idempotent consumer + webhook; tenant envelope re-checked; no DB driver import.
- `src/workflows/` — Step-13 Cloudflare Workflow `GenerateSalesReport`; durable named steps; membership re-checked per step; no DB driver import.
- `src/durable-objects.ts`, `src/user-state.ts` — per-user Durable Object `UserState`; name from `tenantObjectName`.
- `widgets/` — MCP Apps UI; no secrets; no DB access.
- `scripts/` — build/eval/architecture tooling; never shipped to the Worker.

## Boundaries (checked by scripts/check-architecture.sh)

1. **R2** `pg` is imported only in `src/sales/db.ts`.
2. **R3** `set_config('app.tenant_id', ...)` is issued only in `src/sales/db.ts`, inside one transaction (`forTenant`).
3. **R4** KV keys are built only by tenant helpers (`tenantSettingsKey` / `tenantKey`); no ad-hoc key string literals.
4. **R5** Durable Object names are built only by `tenantObjectName`; no ad-hoc names.
5. Required folders (`src`, `src/tools`, `src/sales`, `src/tenant`, `src/auth`, `src/orders`, `src/events`, `src/workflows`) must exist; search errors fail the check.

## Rules not machine-checked here (reviewed + tested)

- No tool/resource input schema has `orgId` / `userId` / `org_id`; identity comes from the verified token only.
- SQL always filters `org_id = current_setting('app.tenant_id', true)`; RLS + `FORCE RLS` + connector role; no `BYPASSRLS` in app paths.
- Secrets are read only from `env`, never hardcoded, never logged; Hyperdrive `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_*` local only.
- Cross-tenant suite (`test/tenancy`) must pass.

The check's header comment states what it cannot catch.
