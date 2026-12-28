**Live MCP URL:** https://learn-mcp-step-07.faqehanoor022.workers.dev/mcp

# Step 07: Multi-tenancy notes

## Status (verified 2026-12-09)

Deployed on 2026-12-07. Read-only checks against the live Worker:

| Request | Result |
| --- | --- |
| `GET /mcp` (no token) | **401** JSON, auth boundary enforced |
| `GET /.well-known/oauth-protected-resource` | **200** |
| `GET /.well-known/oauth-protected-resource/mcp` | **200** |
| `GET /api/auth/.well-known/oauth-authorization-server` | **200** |
| `GET /sign-in` | **200** `text/html` |

Authenticated tool calls from Claude and ChatGPT were verified on 2026-12-07; the screenshots
`claude.png` and `chatgpt.png` are committed in this folder.

## Deployment record (2026-12-07)

- **Worker:** `learn-mcp-step-07` -> `https://learn-mcp-step-07.faqehanoor022.workers.dev`
- **D1 (auth only):** `learn-mcp-step-07-auth` (`4f74f9cc-7620-44ca-9113-12f162b8e81f`)
- **Hyperdrive:** `e61c0433266f44e780b4e57c2ae6808b`, query caching **off**, connecting as
  `stockroom_connector` (`rolbypassrls=false`)
- **KV:** `SETTINGS_KV` (`6076f25f736b4234b9a37b2471976ef4`)
- **Neon:** project `purple-scene-06698963` ("Step 07"), branch `production`, database `neondb`;
  migrations `0001`-`0007` applied (`schema_migrations` tracks them)
- **Secrets:** `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` set with `wrangler secret put`; no value is committed
- **Deploy note:** `wrangler deploy --config wrangler.jsonc` after removing a stale
  `.wrangler/deploy/config.json`, or Wrangler redirects to an old `dist/` config with placeholder ids

The earlier `ZodLazy is not a constructor` deploy blocker is resolved by the `zod/v4` -> `zod` alias
(same fix as step 4); a real `wrangler deploy` now succeeds.

## What this step adds

- **One tenant context per request:** `{ orgId, userId, role, tier }` from the verified token
  (`resolveCaller`), never from tool input. Membership and the current role are re-read from D1 on every
  request, so a removed or demoted member loses access on the next call. There is no switch-company tool.
- **Tenant router** (`src/tenant/router.ts`): shared-tier companies use the shared Hyperdrive + RLS;
  enterprise companies use their own Hyperdrive binding -> their own Neon database. Tools never know the
  tier. A missing enterprise binding fails closed (no shared fallback).
- **Migration `0007`:** `tenants` and `company_settings` with forced RLS.
- **Company tools:** `list_my_companies` (read-only, says to reconnect), `get_company_settings`,
  admin-only `update_company_settings` (Neon + RLS, KV `org:<orgId>:settings`, cache cleared on write),
  admin-only `invite_member` and `remove_member` (Better Auth member/invitation tables, current admin role
  re-checked, 403-style errors for members).
- **Invitation acceptance:** `/accept-invitation?id=<invitationId>` signed-in page + `POST
  /accept-invitation`; acceptance requires a browser session (not the connector token) and a verified
  email matching the invitation. No email is sent by the server.
- **Sign-in + email verification pages:** `/sign-in`, `send-verification-email`, `verify-email` callback;
  dev/test `captureVerificationEmail`; no production provider configured.

The full decision record (three isolation models, the choice, and the test results) is in
[`TENANCY.md`](./TENANCY.md).

## Tests and evidence (2026-12-09)

- `npm test` (`vitest run --config vitest.node.config.ts`): **19 files, 180 tests, 0 failed, 0 skipped**
  on a disposable local PostgreSQL 17 in Docker, including the shared-tier suite and a real second
  dedicated database for the enterprise router. This is the same suite the final audit recorded.
- `npm run typecheck` (`wrangler types && tsc`, strict): **passed**.
- `npm run build` (Vite + Cloudflare plugin): **passed**.
- `npm run test:workers`: **fails to start in this environment** (`@cloudflare/vitest-plugin` cannot
  resolve `bufferutil` on Windows). Unmodified earlier steps fail the same way, so it is environmental,
  not a Step 07 logic failure. It is not claimed as passing.
- Read-only live check of the deployed endpoints: the table under **Status** above.

## Security decisions

- **Tenant only from the verified token.** No tool accepts a company or user id; Zod `.strict()` rejects
  extra keys (for example `org_id`).
- **RLS as a second guard.** Every business query also scopes `org_id = $n`, and Postgres enforces it with
  `FORCE` row-level security and a transaction-local `app.tenant_id`.
- **Least privilege.** The connector role is `NOBYPASSRLS`, cannot change schema or `TRUNCATE`, and does
  not own tables.
- **Names carry the company:** `tenantKey` -> `org:<orgId>:...`, `tenantObjectName` ->
  `org:<orgId>:user:<userId>:...`, `TenantEnvelope` for background work, all built from the context.
- **No secrets in the repo.** `.dev.vars.example` holds placeholders; the Neon URL lives only in
  Hyperdrive; nothing sensitive is logged.

## Not covered

- The **enterprise tier** is proven against a second local database, not a second cloud Neon project.
- **Per-company SSO** is optional and not implemented.
- **Invite acceptance** is Node-tested, not verified in a real browser.
- **Production email delivery** is not configured.
- `npm run test:workers` does not run in this environment.

## Reflection

- **What I learned:** how to keep companies apart with a tenant router that sends each query to the right database, that the real settings live in Neon while the KV copy is only for display, and that a valid token still loses access once membership or role is revoked, because the server re-checks it on every request. The cross-tenant tests proved that one company never reaches another's data.
- **What was hard:** the deploy blocker (`ZodLazy is not a constructor`) and setting up the shared and dedicated databases; I got past it with the `zod/v4` -> `zod` alias and by running the tests against a real PostgreSQL.
- **What I will learn next on my own:** the `@better-auth/sso` plugin, then pgvector in Step 08.
