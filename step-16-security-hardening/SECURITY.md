# SECURITY

Step 16 security hardening for `learn-mcp`. This document is the threat model, the mitigations in place, and the tests that prove them. It is the required `SECURITY.md` for the submission.

## Scope and assets

- **Assets**: company data (orders, reports, drafts, imports), member identities and roles, audit records, the Better Auth session/JWT, the HMAC confirmation secret, the D1 auth database, the Neon company database, the Hyperdrive binding.
- **Trust boundaries**: (1) browser / Claude / ChatGPT client -> MCP server (HTTPS + Bearer token); (2) MCP server -> Better Auth (same Worker, D1); (3) MCP server -> Neon (Hyperdrive); (4) MCP server -> Workers AI (no user data beyond the question/passage); (5) MCP server -> queue consumer -> Neon. Every boundary re-validates identity and authority; nothing is trusted across a boundary.
- **Attacker model**: a cross-tenant user with a valid token for company A trying to read/write company B; a malicious or prompt-injected client sending crafted tool arguments; a user whose role was removed mid-workflow; a leaked token; a leaked confirmation secret; oversized or malformed payloads.

## Entry points

- `POST /mcp` (MCP JSON-RPC, Bearer token).
- `GET /mcp` (SSE stream, same auth).
- `POST /api/auth/*` (Better Auth sign-up/sign-in).
- Queue consumer (`bulk_import_orders` producer -> consumer).
- Workflow steps (`publish_report` workflow).

## Tenant isolation (covered here, tests passing)

- Every tool resolves `orgId`/`userId` from the verified token via `resolveIdentity`; no tool accepts `orgId`/`userId` as an argument. `getUserState` builds the Durable Object name from the verified identity only.
- All SQL filters by `org_id = $1` with the verified value. Cross-company reads return an empty set, not an error that leaks existence.
- Tests: `test/isolation.test.ts` (cross-user / cross-company data isolation).

## Token handling (no passthrough)

- The Bearer token is validated by `@better-auth/mcp` `requireMcpAuth` before any tool runs.
- `src/index.ts` additionally checks `iss` (must start with this server's `BETTER_AUTH_URL` origin), `aud` (must include this server's origin or `.../mcp`), `exp` (refuse expired), and `iat` (refuse future-dated). Missing/invalid -> 401 with a generic message.
- The token is **never** forwarded to Neon, Workers AI, the queue, or any other service. Neon access uses the Hyperdrive binding; Workers AI uses the AI binding. No tool result, log, or error contains the token.
- Tests: `test/security.test.ts` (wrong audience / issuer refused; expired refused).

## Scopes / least privilege

- Read tools (`get_company_status`, `list_orders`, `list_reports`, `list_import_jobs`, `list_events`, `list_members`) require membership in the org.
- Write tools (`create_order`, `update_order`, `create_report`, `approve_report`, `clear_draft`, `import_orders`, `bulk_import_orders`, `create_event`, `rsvp_event`) require `admin` or `member` as appropriate; `approve_report` and `clear_draft` require `admin`.
- Destructive tools require an admin confirmation (see below).
- A user with no membership gets 403 from `resolveIdentity` before any tool runs.

## Destructive / irreversible actions (elicitation + sealed state)

- `clear_draft` (discard an in-progress report draft) and `approve_report` (publish a report) are destructive/consequential. They require a sealed confirmation token.
- Mechanism (`src/security.ts`):
  - `sealConfirmation(orgId, userId, tool, args)` produces an HMAC-SHA256 token over a payload `{v, orgId, userId, tool, argsHash, exp, nonce}` with a 5-minute TTL, using `CONFIRMATION_SECRET`.
  - `verifyConfirmation(token, orgId, userId, tool, args)` recomputes the signature and checks: signature presence, payload parse, version, expiry, and exact equality of `orgId`, `userId`, `tool`, and `argsHash`.
  - `argsHash` is a stable SHA-256 of the canonical JSON of the arguments, so changing any argument invalidates the token.
- Two-call fallback for clients without elicitation: first call returns `confirmation_required` with the exact text the user must type (`DISCARD DRAFT` / `PUBLISH REPORT`) plus the sealed token; the client re-calls with `confirmation_token` + `confirmation_text`. Mismatched text is refused.
- Refusal cases (all tested): missing token, malformed token, tampered signature, expired token, cross-company token, cross-user token, wrong tool, changed arguments.
- Tests: `test/security.test.ts`.

## Input validation

- Every tool validates arguments with Zod schemas before touching the database (ids are positive integers, strings length-capped, enums constrained). Malformed or oversized input is rejected with a 400-style tool error before any query runs.
- Free-text fields (order notes, report titles, event descriptions, import rows) are treated as untrusted data: stored verbatim, returned with an `untrusted: true` marker in tool results, and escaped when rendered in widgets. They are never interpreted as instructions.
- Tests: `test/security.test.ts` (oversized/malformed input rejected; injected instruction in an order note cannot cause a write).

## Background actions re-check authority at run time

- The queue consumer (`imports.ts`) calls `recheckMembership(orgId, userId)` before applying each row; if the user was removed or demoted, the job is marked `failed` and no further rows are written.
- The `publish_report` workflow re-checks the approver's membership and role at the publish step; a demotion between approval and publish aborts the publish.
- Tests: `test/imports.test.ts`, `test/reports.test.ts` (removal/demotion mid-run).

## Secrets

- `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`, the Neon connection string, and the Hyperdrive id live only in Cloudflare secrets / the Hyperdrive binding. They are never in source, logs, errors, or tool results.
- `redactSecrets()` strips known secret substrings from any string before it is logged or returned.
- Rotation: create a new secret value, update it with `wrangler secret put`, redeploy. Old tokens/confirmations signed with the previous `CONFIRMATION_SECRET` stop validating immediately (intended). Rotate `BETTER_AUTH_SECRET` only with a planned session invalidation.
- Tests: `test/security.test.ts` (secrets never appear in logs or tool results).

## Rate limiting

- Per-user write slots are enforced by the `UserState` Durable Object (`takeWriteSlot`). Bulk import and other write-heavy paths consume a slot; exceeding the limit returns a tool error.
- Tests: `test/rate-limit.test.ts`.

## Audit log

- `audit()` records `{at, orgId, userId, tool, outcome, detail}` for confirmations, denials, and destructive actions. Audit entries never contain secrets or raw tokens.

## Tests summary

| Risk | Mitigation | Test |
|---|---|---|
| Cross-tenant read/write | orgId from token, SQL filter | `test/isolation.test.ts` |
| Token passthrough / wrong audience | issuer/audience/expiry checks | `test/security.test.ts` |
| Prompt injection via data | untrusted marking + no write path | `test/security.test.ts` |
| Destructive without confirmation | sealed HMAC token | `test/security.test.ts` |
| Confirmation tamper/expiry/cross-company | verifyConfirmation | `test/security.test.ts` |
| Mid-run authority loss | recheckMembership | `test/imports.test.ts`, `test/reports.test.ts` |
| Secret leakage | redactSecrets + no echo | `test/security.test.ts` |
| Malformed/oversized input | Zod validation | `test/security.test.ts` |
| Rate abuse | Durable Object slots | `test/rate-limit.test.ts` |

## Screenshots

- `claude.png`, `chatgpt.png` in this folder show a successful connection from Claude and ChatGPT to the deployed `/mcp` endpoint.