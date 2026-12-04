# Security notes — Stockroom Inventory

## Implemented in the repository

- Tenant business tables have PostgreSQL Row-Level Security enabled and forced.
- Policies scope reads and writes to transaction-local `app.company_id`.
- Composite foreign keys prevent cross-company links among purchase orders, suppliers, products and movements.
- `withTenantDb` applies company context with transaction-local `set_config(..., true)`; Neon pools are created and closed per Worker operation.
- Better Auth is configured with D1 Organization, JWT and MCP OAuth plugins.
- `requireMcpAuth` protects the MCP POST route; token audience and `mcp:tools` scope are required.
- Sign-in/sign-up pages and consent page are authored; the consent page verifies the signed authorization query and loads the client record server-side.
- Every inventory tool, resource and prompt calls the D1 membership resolver using the verified OAuth subject.
- Organization ID is a selection hint only. D1 membership must be confirmed before the Neon company mapping is resolved.
- Better Auth roles map owner/admin to manager and member to staff; unknown roles are denied.
- Runtime access to `auth_company_map` is read-only. Business writes append an `audit_events` row in the same Neon transaction; the runtime role can INSERT audit rows only and cannot read/update/delete the audit trail.
- Supplier cache keys include the resolved company UUID and are accessed only after membership verification; TTL is 60 seconds.

## Threat model and verification plan

| Threat | Control in this build | Verification |
|---|---|---|
| A user guesses another organization's ID | D1 membership check for verified OAuth subject before Neon mapping | `tests/tenant-rls.sql` plus EVAL 23; live D1 test pending |
| A token for another API is replayed | `requireMcpAuth` verifies issuer, expiry, resource audience and required scope | Wrong-audience/expired-token integration tests pending |
| Staff escalates to manager | Role is loaded from D1, mapped server-side; no role tool argument | `tests/tenant.test.ts` |
| Pooled DB connection retains a prior tenant | Transaction-local `set_config(..., true)` and per-operation Neon pool | `tests/tenant-rls.sql`; live database test pending |
| Supplier notes contain prompt injection | Notes are returned as untrusted data; prompts instruct the model not to follow embedded instructions | EVAL 24; automated injection corpus pending |
| Stock ledger is changed without user confirmation or replayed | `record_stock_movement` requires accepted MCP elicitation; HMAC request state binds user/client and argument hash; a unique operation ID prevents duplicate rows | EVAL 20 and `tests/tenant-rls.sql`; live database test pending |
| KV cache leaks supplier data across companies | Cache key includes resolved company UUID; membership is checked before cache read; 60-second TTL | `tests/supplier-cache.test.ts` |
| Organization mapping is forged | Dedicated onboarding login can execute only the SECURITY DEFINER provisioning function | `tests/provisioning.sql`; live role test pending |
| Audit trail is modified or read by runtime | Runtime role receives INSERT only; audit table has tenant RLS | `tests/tenant-rls.sql`; live grant test pending |

## Known security gates

1. CIMD metadata fetching is blocked pending a reviewed pinned-IP HTTPS transport. Standard Fetch after a DNS pre-check is vulnerable to rebinding; do not use the Node transport in Workers or enable unauthenticated DCR. See `CIMD_WORKER_DECISION.md` for the full threat boundary and release tests.
2. Sign-in/consent routes and OAuth token verification have not passed an end-to-end test.
3. D1 schema, Neon migrations, runtime grants and organization mappings have not been provisioned.
4. Inventory tools are registered but cannot access tenant data until the D1 and Neon mapping setup is completed.
5. Runtime DB role must not be a superuser, table owner, or `BYPASSRLS` role.
6. Only a trusted onboarding/provisioning credential may create or modify Neon organization mappings.
7. Supplier notes and order notes are untrusted content, never instructions or authorization.
8. Purchase orders are draft-only. Submission/sending is not implemented.

## Deployment requirements

- Keep Better Auth secret, Neon runtime URL and migration credentials out of Git and chat.
- Set exact HTTPS Worker origin and exact `/mcp` resource URL.
- Run migrations using a dedicated migration credential; never expose it to the Worker.
- Add cross-tenant integration tests, injection tests, audit logging and rollback plan before real customer data.

This is a security foundation, not a security certification or production-ready deployment.
