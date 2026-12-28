# TENANCY.md — Step 07 multi-tenancy decision record

## Stockroom's ask
Many small distributors on a shared plan + one large retailer on its own database and own sign-in. One deployment,
many tenants; **no tenant may ever see another's**; **no tool accepts org_id/user_id**.

## The three isolation models (book 19.7 / Neon multitenancy)

| Model | Isolation | Cost | Migrations | Noisy neighbour | Backups/compliance | When |
| --- | --- | --- | --- | --- | --- | --- |
| **Shared schema + RLS ("pool")** | app + `FORCE` RLS per transaction (`app.tenant_id`) | lowest | one set | shared DB; per-org limits | shared backups; `org_id` filters + RLS | **default for most companies** |
| Schema per tenant ("bridge") | Postgres schema per org + RLS | medium | run across N schemas | partial | per-schema | niche; **not used** |
| **Database (or Neon project) per tenant ("silo")** | own DB/connection | highest | run across every DB (`db:migrate:all`) | none | per-tenant backups/compliance | **enterprise tier** |

**Decision.** **Shared schema + forced row-level security** for most companies (`tier='shared'`); a **dedicated Neon
database behind the tenant router** for `tier='enterprise'`. **One tenant context per request; no tool knows the tier.**

## Tenant context (book 18.9–18.14)
- `{ orgId, userId, role, tier }` resolved **once per request from the verified token** (`resolveCaller`). **org + user
  never from tool input.** company chosen at connect; **no switch-company tool; no token changes company**;
  `list_my_companies` says reconnect. `@better-auth/mcp` `org_id` claim + `referenceId`. 
- **Membership + current role re-checked against the DB on every request.** A removed member / demoted admin loses
  access on the **next** call. No "removed-but-token-still-valid" gap. 
- `tier` + `database_binding_name` read from `tenants` (RLS); **not exposed to tool code.** 
- **`tenants` table** `(org_id PK, tier CHECK shared|enterprise, database_binding_name)`. 

## Tenant router
`createTenantRouter(env).forTenant(ctx, fn)` → **one `forTenant`** (Step 6) on the **right** connection:
`shared` → shared `env.HYPERDRIVE`; `enterprise` → own `HYPERDRIVE_*` binding → own Neon DB. **No tool knows which.**
Same numbered migrations on **every** tenant DB; **`npm run db:migrate:all`** (+ `ENTERPRISE_DATABASE_URLS`, never
printed/committed). RLS + `app.tenant_id` per transaction on both. 

## Tenant-scoped names (book 18.12)
- `tenantKey(ctx, ...parts)` → `org:<orgId>[:part…]`; per-company settings `org:<orgId>:settings`. Segments sanitized;
  can't inject `:`/`/`/`..`. **org from ctx, never input.** 
- `tenantObjectName(ctx[,name])` → `org:<orgId>:user:<userId>[:name]` (Durable Objects, step 11+). 
- `TenantEnvelope` `{orgId,userId,requestId}` for queue messages/Workflows/tasks/events; **re-checked when handled.**

## Per-company settings + members (`company_settings`, KV)
- `get_company_settings` / admin-only `update_company_settings` (currency, `fiscalYearStart`, `salesThreshold`). Neon +
  RLS; **KV `SETTINGS_KV` `org:<orgId>:settings`; cache cleared on update.** 
- admin-only `invite_member` / `remove_member` via Better Auth **`member`/`invitation`** tables, inside tenant ctx,
  **checking current admin role.** `remove_member` `memberId` (not org/user id); removed member loses access next call.
  403-style errors for members. **list_my_companies** read-only. 

## Invite acceptance limitation (official)
The plugin's endpoints need a **signed-in browser session**, not the connector OAuth token; tools write through Better
Auth's **database adapter inside tenant context**, re-checking admin. **The server sends NO email.** An invitation is
**accepted only for a signed-in user whose verified email matches it.** Reconnection picks company; **no tool changes
the company a token speaks for.**

**Browser acceptance page (added in this audit; not live-verified).** `/accept-invitation?id=<invitationId>` is a
self-contained, dependency-free signed-in HTML page (`src/auth/invitation-page.ts`; route in `src/index.ts`). It is
**not** the connector OAuth token: acceptance requires a **signed-in browser session**. The page checks
`/api/auth/get-session`, then POSTs `{ invitationId }` to `/accept-invitation`, which forwards the request's own
cookies to Better Auth's `POST /organization/accept-invitation` (`src/auth/invitations.ts`, `handleAcceptInvitation`).
The only caller-supplied value is **which invitation id** to accept; **no org/user id can be injected**, the target
company is read from the stored invitation row, and the member created is the session user. Better Auth re-checks on
the real auth DB: pending + **not expired** + `invitation.email` == session email (case-insensitive) +
`organization.requireEmailVerificationOnInvitation` => **verified email**, else `UNAUTHORIZED` / `INVITATION_NOT_FOUND`
/ `YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION` / `EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION`.
No secret/token/connection string is rendered. **No email is sent.** Acceptance is covered by Node tests
(`test/accept-invitation.node.test.ts`: valid, invalid, expired, wrong-company/recipient, unauthenticated,
connector-token-not-a-session, unverified-email, no injection); **not** live-verified in a browser.

**Email verification + sign-in (added):** `/sign-in` self-contained page; `emailAndPassword.requireEmailVerification=true`; `POST /api/auth/send-verification-email`; `GET /api/auth/verify-email` callback; `emailVerification.expiresIn=3600`; `organization.requireEmailVerificationOnInvitation=true`. Development/test `src/auth/email.ts` `captureVerificationEmail` captures verification messages safely; **no production email provider is configured or claimed**; production must replace it with a real provider + secrets. Unverified users cannot accept invitations or access protected company functionality (`resolveCaller` re-checks `user.emailVerified` every request). Acceptance mechanics tested; **not live-verified.**
The **MCP connector reconnect picks company**; **no tool changes the company a token speaks for.**

## Optional per-company SSO
Not implemented (official optional). Would use Better Auth `@better-auth/sso` linking a company OIDC provider to its
org; SSO users land in that company as `member`. Differs from step-4 setup; membership re-check still applies; a user
in two companies picks at connect. 

## Security preserved
Better Auth unchanged; `requireMcpAuth`; no weakening. **RLS FORCE + `NOBYPASSRLS` + no TRUNCATE + org in every key +
`app.tenant_id` per txn + no SECURITY DEFINER + no secrets + no rows in logs.** `tenants`/`company_settings` RLS. 

## Cross-tenant test results
**`test/tenancy/` + `test/company-tools.node.test.ts`.** Latest full Node run: **169 tests green, 18 files** (`npm test`,
real local PostgreSQL 17 + real dedicated enterprise test database). Shared-tier suite: two companies; act as A reach B
via **guessed order IDs, customer/product IDs, resource URIs, KV keys, WHERE-removed query (RLS blocks), switching to a
company you don't belong to, access after removal, demoted admin, cross-tenant write. Every attempt fails.**
Dedicated tier: `enterprise-router.node.test.ts` routes a real `tier='enterprise'` context to a **second local database**
via its own binding, sets `app.tenant_id` there, proves the shared company's rows are absent, proves a missing enterprise
binding fails closed (no shared fallback), and runs `list_orders` through the router. Company tools are also tested with
real `company_settings` + RLS (partial update preserves other fields, KV key is org-scoped and cleared, member gets 403,
cross-company/self removal refused).

## Current status (2026-12-09)
**Deployed** on 2026-12-07 as `learn-mcp-step-07` (`https://learn-mcp-step-07.faqehanoor022.workers.dev/mcp`) with D1 auth, Hyperdrive (query caching off) and the settings KV; the full Node suite passes (**180 tests, 19 files**). The `ZodLazy is not a constructor` blocker was resolved with the `zod/v4` -> `zod` alias (same fix as step 4).

Still not covered:
- **Enterprise tier on a real cloud database.** The router is tested against a second local PostgreSQL database; no second Neon project was created for an enterprise company.
- **Per-company SSO** is optional and not implemented.
- **Invite acceptance in a browser** is Node-tested only; it needs a signed-in session and a verified email.
- **Production email delivery.** Dev/test captures verification mail; no provider is configured.
- `npm run test:workers` does not start in this Windows environment, so the Node suite is the evidence.


