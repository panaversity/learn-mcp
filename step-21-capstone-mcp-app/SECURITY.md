# Security: threat model and hardening

A short threat model for Stockroom, built the same way step 16 taught for the sales server, applied
fresh to this product's own tools and data.

## Threats considered, and what stops each one

| Threat | What stops it | Where |
| --- | --- | --- |
| A forged or stolen-scope token reaching `/mcp` for a company it isn't a member of | `requireMcpAuth` verifies the token's signature and audience (bound to this exact `/mcp` URL, RFC 8707) before any tool runs; the company and role are then looked up fresh from the verified `userId` on every request, never taken from the token's own claims or cached | `src/index.ts`'s `fetch()`, `src/auth.ts` |
| A tool call naming another company's id, row or object, in any argument | No tool, resource or prompt accepts an org/company id as input at all - the signed-in company always comes from the verified request context (`getTenantContext()`), and row-level security on every business table is the backstop even if a tool's own SQL ever dropped its `org_id = $1` filter | every tool handler, `db/migrations/0004_row_level_security.sql` |
| A removed member keeping access with an old, still-valid token | Membership and role are re-checked against D1 on every single request, never cached in the token or anywhere else - removal takes effect on the member's very next call, proven by `test/tenancy.test.ts`'s "a removed member loses access on their very next call" | `src/index.ts`'s `fetch()` |
| A non-admin changing settings, approving a purchase order, or adding a supplier terms document | Every write tool that should be admin-only checks `ctx.role !== "admin"` and refuses with a clear error before doing anything | `update_company_settings`, `approve_purchase_order`, `add_supplier_term_document`, `upgrade_plan` |
| An accidental or malicious bulk approval/adjustment with no way back | `approve_purchase_order` changes stock on hand and can't be undone through this tool - it goes through step 16's elicitation confirmation pattern (`requireConfirmation`/`verifyConfirmRequestState`) before it runs at all | `src/index.ts`, `src/confirm.ts` |
| A write-tool call flood running up this server's own Cloudflare/Neon bill | Every write tool calls `enforceRateLimit` (20 calls/minute per signed-in user, `UserState`) before doing anything; every tool call, read or write, also counts against the company's own monthly plan limit (`checkPlanAndUsage`, `CompanyUsage`) | `src/user-state.ts`, `src/billing.ts` |
| A stored prompt-injection attempt in a supplier terms document or a purchase order's own text reaching the model as an instruction | `splitIntoPassages`/`replaceSupplierTermDocument` treat every line as inert text, never parsed for instructions or executed - proven directly in `test/injection.test.ts` with a real injected-looking string stored byte-for-byte and never acted on | `src/retrieval.ts`, `test/injection.test.ts` |
| A Stripe webhook forged by someone other than Stripe | `handleStripeWebhook` verifies Stripe's own signature (`constructEventAsync`) before trusting anything in the payload - a bad or missing signature gets a 400, nothing is applied | `src/stripe.ts` |
| Least privilege on the database connection itself | The connector role (`learn_mcp_connector`) has no `BYPASSRLS` and no admin rights - row-level security is enforced for it the same as for any other caller, not just for tools that remember to filter | the Neon project's own role setup (see NOTES.md) |

## Tests for each risk

- Cross-tenant isolation (the first four rows above): `test/tenancy.test.ts`, run against the real
  deployed-shape database with row-level security actually enforced, not mocked.
- Prompt injection through stored text: `test/injection.test.ts`.
- Confirmation before a destructive action: exercised by `approve_purchase_order`'s own
  `requireConfirmation` call, the same mechanism step 16's `test/confirm.test.ts` already proves
  (inherited unchanged in this step - see `test/confirm.test.ts`).

## What this doesn't cover yet

- No automated test specifically drives the rate limit or the plan/usage gate to its actual limit
  and checks the refusal message end to end (both are exercised structurally - the code path
  exists and is called in the right place - but not load-tested).
- Single sign-on (Better Auth's SSO plugin, asked for in this step's own prompt 3) is wired into
  the dependency list but not actually configured against a real identity provider - there is no
  real OIDC/SAML provider connected in this sandbox to test it against. A real client's own IdP
  details are what this would need.
