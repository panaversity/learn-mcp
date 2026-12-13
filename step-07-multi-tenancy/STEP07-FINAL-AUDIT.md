# Step 07 final audit

> **Superseded (2026-12-07).** This audit was written before the deployment. The step is now deployed to Cloudflare Workers and was tested from Claude and ChatGPT, with screenshots committed. See [`NOTES.md`](./NOTES.md) for the current state; the audit below is kept as history of the local review.

**Scope:** `step-07-multi-tenancy` only. No files in another step were edited. Nothing was deployed, and no remote
database, secret, migration, commit, tag or push was changed.

**Verdict: NOT deployment-ready.** The local implementation and the database-backed test suite are green, and the
tenant-isolation core is credible. The browser invitation-acceptance page has been **added and covered by Node tests**
(signed-in + pending + not-expired + matching + verified email; no injection), but it is **not live-verified** and has a
**Sign-in + email verification are now implemented** (`/sign-in`, `/api/auth/send-verification-email`, `/api/auth/verify-email`, `requireEmailVerification=true`, dev/test `captureVerificationEmail`); a real invitee must be `emailVerified`, which **production email delivery requires a provider to be wired** (not claimed). Separately, the **ZodLazy deploy blocker is still unresolved**, and no
live deployment/cloud resources exist. The prepared binding/config list is in [`DEPLOYMENT.md`](./DEPLOYMENT.md).

## Verification evidence (run on 2026-12-05)

| Command | Result | Evidence |
| --- | --- | --- |
| `npm run typecheck` (`wrangler types && tsc`) | **PASS**, exit 0 | No `tsc` errors; Wrangler generated `AUTH_DB`, `HYPERDRIVE`, `SETTINGS_KV` types. |
| `npm test -- --reporter=dot` (real PostgreSQL 17 in Docker `pg-test`, `127.0.0.1:55432`) | **PASS**, exit 0, **19 files / 180 tests** | Duration 91.67s. Shared DB + a second dedicated enterprise DB. Includes `test/accept-invitation.node.test.ts` (13 tests). |
| `npm run build` | **PASS**, exit 0 | Vite production build produced `dist/learn_mcp_step_07/index.js`. |
| `node --check db/migrate-all.mjs` | **PASS**, exit 0 | Syntax valid after removing the RLS-invalid `tenants` enumeration. |
| `npm run test:workers` | **FAIL (environment)** | `@cloudflare/vitest-plugin` cannot resolve `bufferutil`; "Fallback service failed to fetch module". Same Windows Workers-pool issue seen in earlier steps. Not claimed as passing. |
| Secret-file check | **PASS** | Only `.dev.vars.example` exists; no `.dev.vars` or `.env*` file. No connection string or secret is committed. |

The test suite is not skipped by a missing database in this run: Docker `pg-test` was up, so the real-DB files executed
rather than skipping. A green run without PostgreSQL would only prove the pure-logic subset.

## Acceptance checklist (README `## Submission checklist`)

| Item | Status | Notes |
| --- | --- | --- |
| Fork synced with the bootcamp repo | **NOT RUN** | Not part of this audit; no remote Git operation. |
| All code in `step-07-multi-tenancy/` and pushed to fork | **FAIL / NOT RUN** | Code is in the folder; nothing was committed or pushed (as instructed). |
| No secrets committed (`.dev.vars.example` only, no Neon URLs) | **PASS** | Verified no `.dev.vars`/`.env`; `wrangler.jsonc` has placeholders only. |
| Server deployed and `/mcp` works | **BLOCKED** | Not deployed. `wrangler deploy` blocker `ZodLazy is not a constructor` (`code 10021`) remains; not retried/bypassed. |
| `TENANCY.md` has comparison, decision and test results | **PASS** | Updated with current results, dedicated-tier coverage, and the invitation-acceptance flow + residual limitation. |
| Cross-tenant suite passes for shared + dedicated; no tool takes a company/user ID | **PASS** | 180 tests; `test/tenancy/` (shared) + `test/tenancy/enterprise-router.node.test.ts` (real second DB); schema scan asserts no `org_id`/`user_id` fields. |
| Works in claude.ai or Claude Desktop | **NOT RUN** | Needs a live deployment and a connected client. |
| Works in ChatGPT (custom MCP server) | **NOT RUN** | Needs a live deployment and a connected client. |
| `claude.png` / `chatgpt.png` screenshots committed | **NOT RUN / MISSING** | No screenshots were fabricated or added. |
| `NOTES.md` starts with the live `/mcp` URL | **FAIL** | It starts with a status section and says "Not deployed"; there is no live URL to record. |
| Reflection: learned / hard / next | **PASS** | Three reflection lines are present in `NOTES.md`. |
| Tagged `step-07-done` and pushed | **NOT RUN** | As instructed: no commit, tag or push. |
| Submitted through the form | **NOT RUN** | No submission performed. |

## Functional requirements (`## What you will build` and prompts 3-7)

| Requirement | Status | Evidence / gap |
| --- | --- | --- |
| `TENANCY.md` compares the three isolation models and records a decision | **PASS** | Shared schema + RLS by default; dedicated database for enterprise. |
| Tenant module resolves `{ orgId, userId, role, tier }` once per request from the verified token | **PASS** | `src/auth/caller.ts`, `src/tenant/tenant.ts`; membership and current role re-read from D1 every request. |
| `tenantKey`, `tenantObjectName`, `TenantEnvelope` helpers | **PASS** | Unit-tested in `test/tenancy/tenancy.node.test.ts`, including segment-injection rejection. |
| No tool accepts an org/user ID as input | **PASS** | Company tools use `.strict()` schemas and are scanned in `test/company-tools.node.test.ts`. |
| Tenant router: shared Hyperdrive + RLS vs enterprise own Hyperdrive/database | **PASS (local)** | `src/tenant/router.ts`; real dedicated-DB test; missing binding fails closed with no shared fallback. |
| Same numbered migrations across every tenant database (`db:migrate:all`) | **PASS (script reviewed)** | Runs `db/migrations/*.sql` across `DATABASE_URL` + `ENTERPRISE_DATABASE_URLS`. It was not run against remote databases. |
| `list_my_companies` | **PASS** | Read-only; tells the user to reconnect; no switch tool. |
| `get_company_settings` / admin `update_company_settings` (Neon + RLS, KV `org:<orgId>:settings`, cache cleared) | **PASS** | Real `company_settings` + RLS tests. Audit fixed a partial-update bug that reset currency to `USD`. |
| Admin `invite_member` / `remove_member` via Better Auth tables, admin re-check, 403-style member errors | **PASS (tool layer)** | Invitation/member rows are scoped to the verified org. Audit fixed false-success removal and added self/cross-org guards. |
| Invitee accepts on a signed-in page; verified email must match; no email sent | **PASS (mechanics, Node-tested) / BLOCKED (verified-email infra)** | `/accept-invitation?id=<invitationId>` self-contained signed-in page (`src/auth/invitation-page.ts`); POST `/accept-invitation` -> `handleAcceptInvitation` -> Better Auth `POST /organization/accept-invitation`; `organization.requireEmailVerificationOnInvitation=true`. Tests (`test/accept-invitation.node.test.ts`, 13): valid accepted; invalid/expired/non-pending rejected; wrong-company/wrong-recipient rejected; **unauthenticated rejected (401)**; connector OAuth token not a session; **unverified email rejected**; no org/user injection; no secret rendered. **Not live-verified.** Update: `/sign-in` page + email-verification request/callback + dev `captureVerificationEmail` + `requireEmailVerification=true` added; **production email provider not configured/claimed**. No email is sent. |
| Migration `0007` adds `tenants` + `company_settings` with forced RLS | **PASS** | Both tables `ENABLE` + `FORCE` RLS; connector read/write, no TRUNCATE. |
| Cross-tenant suite: guessed IDs, URIs, KV keys, WHERE-removed query, switching, access after removal | **PASS** | Shared-tier attempts all fail; dedicated DB test proves the enterprise company sees only its own rows. |
| Per-company SSO | **NOT DONE (optional)** | Explicitly optional in the README; recorded as not implemented. |

## Fixes made during this audit

1. **`update_company_settings` partial updates** (`src/tools/company.ts`): the UPSERT now uses
   `COALESCE($2, company_settings.currency)`, so changing only the threshold no longer resets currency to `USD`.
   Covered by a real-DB test.
2. **`remove_member` false success** (`src/tools/company.ts`): checks `meta.changes`; an id outside the caller's
   company now returns "Member not found in your company", and an admin cannot remove themselves. Covered by tests.
3. **`db/migrate-all.mjs`**: removed a query that tried to enumerate `tenants` over an owner connection. With forced
   RLS even the owner sees only the current tenant, so that query could never list enterprise rows; enterprise owner
   URLs are supplied explicitly instead.
4. **Real dedicated-tier tests and harness**: the test harness now provisions a second local database and the router
   is exercised against it (`test/tenancy/enterprise-router.node.test.ts`).
5. **Company-tool tests** (`test/company-tools.node.test.ts`): settings defaults/cache/independence, member refusal,
   partial updates, invite scoping, and remove guards.
6. **Documentation**: `TENANCY.md`/`NOTES.md` now report current results and the remaining gap; `DEPLOYMENT.md` lists
   bindings, secrets, migration inputs and the deployment order. `test/tenancy/tenancy.node.test.ts` no longer claims
   its second company is dedicated when that file only covers the shared tier.
7. **Browser invitation acceptance** (`src/auth/invitations.ts`, `src/auth/invitation-page.ts`, route in `src/index.ts`):
   `/accept-invitation?id=<invitationId>` self-contained signed-in page + `handleAcceptInvitation` reusing Better Auth
   `organization/accept-invitation`; `organization.requireEmailVerificationOnInvitation=true`; **no org/user injection;
   no secret rendered; no email sent.** 13 Node tests (`test/accept-invitation.node.test.ts`).

## PASS / FAIL / BLOCKED / NOT RUN summary

**PASS**
- Tenant context from the verified token, membership/role re-check on every request, no org/user tool inputs.
- Tenant-scoped helpers and cross-tenant naming tests.
- Shared/enterprise router with a real second database; missing enterprise binding fails closed.
- Company settings/member tools with RLS, KV scoping, admin re-checks, and the audit fixes above.
- Migration `0007` and forced RLS on `tenants` / `company_settings`.
- `typecheck`, Node test suite (19 files / 180 tests), and production build.
- No committed secrets; `.dev.vars.example` only.
- Browser invitation-acceptance page `/accept-invitation` + `handleAcceptInvitation`, Node-tested; signed-in + pending + not-expired + matching + verified email; no injection.
- `TENANCY.md`, `NOTES.md`, and the prepared `DEPLOYMENT.md`.

**FAIL**
- **Built-in HTML `/sign-in` page added**; acceptance requires an already-signed-in + verified session. Not live-verified in a browser.
- `NOTES.md` cannot start with a live `/mcp` URL because there is no live deployment.
- No committed `claude.png` / `chatgpt.png` evidence.

**BLOCKED**
- `wrangler deploy`: `ZodLazy is not a constructor` (`code 10021`) before upload; not retried/bypassed.
- `npm run test:workers`: Workers-pool module-resolution failure (`bufferutil` / fallback service) on this machine.
- Real enterprise infrastructure: no cloud enterprise Neon database or Hyperdrive binding exists; only the local
  dedicated test database was exercised.
- `wrangler.jsonc` placeholders (`AUTH_DB`, shared Hyperdrive, KV) cannot be filled without creating real resources;
  `DEPLOYMENT.md` documents exactly what is needed.
- **Production email delivery not configured:** `organization.requireEmailVerificationOnInvitation=true`, `emailAndPassword.requireEmailVerification=true`, email-verification request/callback + `/sign-in` are implemented and Node-tested, and a dev/test `captureVerificationEmail` adapter captures messages safely. **No production email provider is configured/claimed**; production must replace `captureVerificationEmail` with a real provider + secrets. Not live-verified.

**NOT RUN**
- Deployment, remote migrations, live `/mcp`, Claude/ChatGPT connections, screenshots, tag, push, submission.
- `db:migrate:all` against remote databases (only its local syntax and the test harness were verified).
- Live browser acceptance of an invitation in a real deployed app / real D1 (Node tests use Better Auth + in-memory adapter).

## Residual risks / observations (not changed)

- `resolveTenantRouting` falls back to `shared` on any `tenants` read error. This cannot leak another company's rows
  (RLS still applies), but a transient error could route an enterprise company to the shared database and show an empty
  dataset. Consider failing the request instead of silently downgrading once deployment is possible.
- `invite_member` writes the Better Auth `invitation` row directly (not via Better Auth `createInvitation`). The added
  acceptance page relies on Better Auth `acceptInvitation` re-checking recipient/expiry/status on the real DB;
  duplicate/pending invitations are not currently de-duplicated; no live D1 round-trip of a tool-created invitation
  was exercised in Node tests.
- `remove_member` blocks self-removal; it does not add a separate "last admin" rule because the caller remains an admin.

## Readiness statement

Step 07 is **not ready to deploy**. It is ready for a deployment **review** of the tenant-isolation core and the
prepared configuration, but the reviewer must treat the invitation-acceptance page (implemented + Node-tested, not
live-verified; **verified-email infrastructure missing**), the ZodLazy deploy blocker, the real enterprise resource
setup and all live-client evidence as open items. No success is claimed for anything in the BLOCKED or NOT RUN lists.


