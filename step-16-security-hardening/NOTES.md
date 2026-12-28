Live `/mcp` URL: **https://learn-mcp-step-16.learn-mcp-step-14.workers.dev/mcp** (deployed 2026-12-09)

# Step 16 - Notes

## Live server

Deployed as Worker `learn-mcp-step-16` on `learn-mcp-step-14.workers.dev`, with D1 `learn-mcp-step-16-auth` (auth migrations applied), KV `learn-mcp-step-16-settings`, queues `learn-mcp-step-16-order-imports` / `-dlq` and `learn-mcp-step-16-events` / `-dlq`, the step-15 Hyperdrive config (same Neon database, no new branch), and the `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` and `CONFIRMATION_SECRET` secrets.

- `/mcp` without a token: 401 with `WWW-Authenticate` pointing at `/.well-known/oauth-protected-resource/mcp`.
- OAuth discovery (`/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server/api/auth`, `/api/auth/jwks`): 200, same as step 15.
- `/sign-in`, `/sign-up`, `/consent`, `/select-company`: 200 HTML.

## Local verification recorded in this run

- `npm run typecheck`: passed.
- Focused auth, authorization, client allowlist tests: 65 passed, 1 skipped.
- `test/security-hardening.node.test.ts`: 42 passed, 1 skipped.
- Events protocol: `test/events-protocol.node.test.ts` passes listing, poll scoping, subscription lifecycle, revoked-member authorization, and cross-tenant isolation. Combined focused run: 62 passed, 1 skipped across 3 files.
- `npm run typecheck` was rerun after Events protocol registration and passed.
- PostgreSQL/vector-backed checks and Cloudflare Workers tests were not verified here because the required local services are unavailable.

## External acceptance (2026-12-10)

Tested in Claude and ChatGPT against the deployed server; screenshots are saved in this folder (`claude.png`, `chatgpt.png`, plus numbered extra views `claude1.png`, `claude3.png` and `chatgpt1.png` to `chatgpt4.png`). Step 16 is not a defence milestone. Tagged `step-16-done-v2` and pushed to the fork.

## Verification update (2026-12-09)

- Registered the tenant-bound MCP Events methods, bulk order-import producer, post-commit outbox drain, and queue consumers with dead-letter routing. Queue consumers re-check current import membership/role before writes; imports require sealed confirmation.
- Added the missing sealed confirmation to `update_company_playbook` (it overwrites stored playbook values), and restored the `events_outbox`/`events` sequence grant in `0010_events.sql` that the step-15 copy had dropped (without it, `create_order` fails against a real database).
- `npx wrangler types --include-runtime=false` and `npx tsc --noEmit`: passed (exit 0).
- `npm test` against a disposable local Postgres 17 + pgvector: 219 passed, 0 skipped across 24 files (security proofs, RLS / cross-tenant isolation, order imports, events/outbox, MCP integration).
- `npm test` with no database: 102 passed, 117 DB-required tests skipped by design.

## Reflection
- What I learned: security is a pile of small, testable controls, not one auth switch - verify the token's issuer, audience and expiry, give every tool its own scope, seal confirmation state, treat database and widget text as untrusted data, and audit what happened.
- What was hard and how I got past it: making destructive tools safe without breaking their normal flow. I used the stateless `input_required` pattern with a sealed, single-use, expiring `requestState` bound to company, user, tool and arguments, plus a plain two-call fallback, then tested tampered, expired, replayed and cross-company retries.
- What I will learn next on my own: how to review a threat model against a real deployment, and how to keep these controls alive as later steps copy the code forward.
