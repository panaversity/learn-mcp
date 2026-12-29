# Security

## Threat model

**Assets:** company inventory data (products, stock, suppliers, purchase orders), supplier documents/passages, company settings, billing/usage state, auth sessions/tokens, and secrets (Better Auth, confirmation HMAC, Stripe, DB/Hyperdrive bindings).

**Actors:** signed-in staff/manager/owner users; an authenticated user from another company (tenant isolation threat); a malicious MCP client/prompt-injection payload in tool/document content; an unauthenticated internet caller; a forged Stripe webhook caller.

**Trust boundaries:** Cloudflare Worker `/mcp` boundary (OAuth bearer token required for MCP calls); Better Auth/D1 identity boundary; Neon row-level security boundary (`app.tenant_id` set per transaction); Durable Object/KV key boundary (`org:<orgId>:...`); Stripe webhook signature boundary; confirmation/request-state HMAC boundary for destructive actions.

**Assumptions:** secrets are set via Worker secrets / env files not committed; Hyperdrive/DB connector role is least-privilege (no `BYPASSRLS`); clients may be prompt-injected and tool outputs may contain untrusted data.

## Risks and tests (one test per risk)

| Risk | Control | Test |
|---|---|---|
| R1. Open redirect / HTML injection on sign-in page leaks users or runs script | Redirect only allows safe same-origin path; CSP `default-src 'none'`; markup not reflected | `test/security.test.ts` - "does not reflect markup from the sign-in redirect (R1)" and "keeps a safe same-origin redirect intact" |
| R2. Database/secret values leak in error messages | Error summaries return only safe type/code, never raw DB/secret text | `test/security.test.ts` - "never prints raw database messages in error summaries (R7)" |
| R3. Cross-tenant data access (another company reads/writes data) | Every business row scoped by `org_id`; RLS forced with `USING/WITH CHECK` on `current_setting('app.tenant_id', true)`; tenant set per transaction via `forTenant` | `test/query-guard.test.ts` - schema/RLS policy checks and "routes ... database calls through forTenant and scopes each query to org_id"; `test/two-user-isolation.test.ts` - MCP isolation for companies/users |
| R4. Tenant routing/key confusion | Tenant DB/router resolves shared Hyperdrive; tenant-scoped key/name helpers build `org:<orgId>:...` only | `test/tenant-db.test.ts` - "routes every tenant to the one shared Hyperdrive connection"; `test/tenant.test.ts` - tenant key/DO name/envelope tests |
| R5. Wrong role/insufficient scope performs privileged action | OAuth scopes advertised/checked; role read from membership; owner/manager-only actions gated | `test/scopes.test.ts` - OAuth scope tests; `test/two-user-isolation.test.ts` - "refuses member management..." for staff role |
| R6. Destructive action executed without explicit confirmation | Destructive tools require elicitation confirmation; sealed requestState binds company/user/tool/args/expiry; two-call fallback uses sealed token | `test/confirmations.test.ts` - ask-before-remove, accept, wrong word, decline, missing/tampered/expired/replayed requestState, wrong company/user, fallback token checks |
| R7. Confirmation replay/tampering across users, companies, or changed args | HMAC-sealed state/token includes bound context; rejects mismatch/expiry/tamper | `test/confirmations.test.ts` - refuses changed/expired/replayed requestState (other company/user) and refuses fallback token reused with different arguments |
| R8. Prompt injection via untrusted supplier/document/CSV content | Untrusted data wrapped in labeled envelope; closing tags neutralized; labels sanitized/capped | `test/untrusted.test.ts` - wrapping/label sanitization/cap and "cannot be ended early by a crafted closing tag" |
| R9. Billing abuse / quota bypass | Per-company monthly usage counted atomically in `OrgBilling` DO; tool gate checks allowance; plan-control calls can be zero-cost as designed | `test/org-billing.test.ts` - atomic limit enforcement/reset/normalization; `test/usage-gate.test.ts` - charges product call, returns exhausted allowance, checks plan controls at zero cost |
| R10. Forged Stripe webhook / replayed or tampered payment event | Verify Stripe `t=...,v1=...` HMAC-SHA256 signature and timestamp tolerance; reject malformed/non-POST | `test/billing-webhook.test.ts` - valid signature accepted, tampered/wrong secret/malformed/old timestamp rejected, multiple v1 handling, non-POST guard |
| R11. Unsafe SQL / missing org filter in business queries | Business SQL must include `org_id` filter and use tenant boundary; architecture/query guards check source | `test/query-guard.test.ts` - "Business query ... missing org_id filter" checks for `company-settings.ts` and `audit.ts`; `scripts/check-architecture.sh` - tenant boundary/secret/name rules |
| R12. Secret exposure in source/config | Secrets only read by owning auth/confirmation modules; no secrets committed (`.dev.vars.example` only); architecture check enforces | `scripts/check-architecture.sh` - rule 3 "only auth.ts, auth-pages.ts and confirmations.ts may read these secrets" (pass on 2026-12-29 after fixing `index.ts`) |
| R13. Audit gaps for sensitive actions | Audit tool/outcome helpers record tool name and outcome classification without storing sensitive args | `test/audit.test.ts` - `auditToolName` and `auditOutcome` classification tests |

## Verification run (2026-12-29)

- `npx tsc --noEmit`: pass.
- `bash scripts/check-architecture.sh`: pass.
- `npm test`: 22 passed / 4 failed files, 126 passed / 10 failed tests (136 total) in this run; failures need follow-up before claiming full green.

## Notes / residual risk

- Live client evaluations (Claude/ChatGPT) and real Stripe live-mode payment were not production-validated here; staging/production deploys were completed and manual prompt checks were user-confirmed.
- Usage/rate limits and billing are per-company plan settings; tune limits from observed usage before production launch.
