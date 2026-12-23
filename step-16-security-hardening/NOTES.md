Live MCP server: https://learn-mcp-step-16.aqma.workers.dev/mcp

# Step 16 notes: Security hardening

The full threat model, every risk with its fix and the test that proves it, is in [SECURITY.md](SECURITY.md). These notes are the short version, plus what to check by hand.

## Branch and commits

Branch `claude/project-thread-q6imiu`: copied from step 15 (prompts 1 to 3 committed as 6367abf), prompt 4 as a71f758, prompt 5 as 374c569, prompt 6 as 26ed228, prompt 7 (not committed yet).

## Infrastructure

Step 16 shares the resources set up on 3 December 2026 instead of creating its own:

- Hyperdrive `learn-mcp-shared` and `learn-mcp-shared-enterprise` (Neon Production and its enterprise branch).
- D1 `learn-mcp-step-14-auth` for sign-ins, with the shared `BETTER_AUTH_SECRET`.
- Step 15's `CONFIG` KV namespace.

Its own resources:
- the Worker `learn-mcp-step-16`;
- the queues `learn-mcp-step-16-order-imports`, `learn-mcp-step-16-order-imports-dlq` and `learn-mcp-step-16-events` (created on 4 December 2026);
- the Durable Objects and the Workflow, which belong to this Worker;
- its own secret `CONFIRM_STATE_KEY`, which seals confirmations. The production value is different from the local one and is kept in the git-ignored `.dev.vars.production`.

It was deployed on 4 December 2026 with `npm run deploy -- --secrets-file .dev.vars.production`.

## What changed, prompt by prompt

| Prompt | What I did | Where |
| --- | --- | --- |
| 1 to 2 | Threat model: assets, attackers, entry points, 13 ranked risks, and three decisions (shared older steps accepted, no email verification yet, admins only for webhooks) | SECURITY.md sections 1 to 8 |
| 3 | Scopes per tool (`stockroom:read`, `stockroom:write`, `stockroom:admin`), 401 and 403 with `WWW-Authenticate`, the role still checked in the database, no token passthrough, `invite_member` gives the same answer whether or not an account exists | `src/auth/scopes.ts`, `src/index.ts`, `test/security/tokens.test.ts` |
| 4 | Confirmations for `remove_member`, `clear_draft`, `add_policy_document` (when it replaces a document) and `bulk_import_orders`. They use a form elicitation, or a two-call fallback, sealed with HMAC. Each one is bound to the company, user, tool and arguments, expires in 5 minutes and can be used once | `src/security/confirmations.ts`, `test/security/confirmations.test.ts` |
| 5 | Outsider-written text (customer names, CSV values, event payloads) is marked as untrusted data, CSV values are quoted in messages, the background jobs run as named service identities, and inputs have size limits | `src/security/untrusted.ts`, `src/security/service-identities.ts`, `test/security/untrusted.test.ts` |
| 6 | No secret in code, results or logs (errors are logged as a code only). A per-user request limit of 120 a minute (429 with `Retry-After`). An audit log line for every tool call and every refused request. How to rotate each secret | `src/security/audit.ts`, `src/security/redact.ts`, `test/security/secrets-and-audit.test.ts` |
| 7 | Every risk R1 to R13 is mapped to a passing test or accepted with its reason. A new consent-page test covers R12. Deployed | SECURITY.md section 6, `test/security/consent-page.test.ts` |

## Test results

Final run on 4 December 2026, on the code as deployed after prompt 7 (`npm test`, against the dev Neon branch):

- **Full suite:** 320 tests passed and 5 were skipped, across 39 files. 3 files reported failures, and all three were timeouts against dev Neon:
  - `get-import-status`, where the setup hook timed out after 10 s;
  - `reports/tools`;
  - `reports/workflow`.
- **Those three files run alone:** 24 of 24 passed.
- **Security tests alone** (`npx vitest run test/security`): 47 of 47 passed in 5 files: `tokens`, `confirmations`, `untrusted`, `secrets-and-audit` and `consent-page`.
- Some tests against dev Neon time out now and then when the whole suite runs at once. Rerun the file on its own before treating one as a real failure.

### Which test proves each risk

| Risk | Fix or decision | Test |
| --- | --- | --- |
| R1 Prompt injection through data | Fixed: outsider text is marked untrusted and quoted | `test/security/untrusted.test.ts` |
| R2 Destructive tools without confirmation | Fixed: confirmation through elicitation, or the two-call fallback | `test/security/confirmations.test.ts` |
| R3 Older steps share sign-ins and data | Accepted (decision 1); a token for another step is refused here | `test/security/tokens.test.ts` (wrong audience) |
| R4 Invite trusts the email | Partly fixed: same answer whether or not an account exists; email verification left for later (decision 2) | `test/tenancy/company.test.ts` |
| R5 No scopes per tool | Fixed: read, write and admin scopes, 401 and 403 | `test/security/tokens.test.ts` |
| R6 Stale authority in background work | Fixed: re-checked before each write; named service identities | Mid-run removal and demotion tests in `imports`, `reports`, `tasks`, `events` and `test/security/confirmations.test.ts` |
| R7 Any member can subscribe to webhooks | Fixed: admins only (decision 3) | `test/security/tokens.test.ts`, `test/events/isolation.test.ts` |
| R8 Abuse of read tools and paid services | Fixed: 120 requests per minute per user; sign-in limited per IP | `test/security/secrets-and-audit.test.ts` (rate limits), `test/state/rate-limit.test.ts` |
| R9 No audit log | Fixed: one audit line per tool call and per refused request | `test/security/secrets-and-audit.test.ts` (audit log) |
| R10 Secrets shared and not rotated | Fixed: no secret in results or logs; rotation documented. Shared auth secret accepted | `test/security/secrets-and-audit.test.ts` (secrets) |
| R11 Server-side request forgery through webhooks (DNS rebinding) | Accepted (platform limit); addresses checked at subscribe and at send | `test/events/webhook.test.ts` |
| R12 Consent phishing | Fixed: warning for apps that registered themselves, values shown as text only | `test/security/consent-page.test.ts` (4 tests, new in prompt 7) |
| R13 Oversized input | Fixed: bounds on inputs and `events/*` parameters | `test/security/untrusted.test.ts` (input limits) |

### Smoke test after the deploy

- `POST /mcp` with no token returns **401**. Its `WWW-Authenticate` header points at the protected-resource metadata and asks for `offline_access stockroom:read stockroom:write`.
- `POST /mcp` with a fake bearer token returns **401**.
- `/.well-known/oauth-protected-resource/mcp` lists the scopes `stockroom:read`, `stockroom:write` and `stockroom:admin`.
- `/consent` loads (200).

## Manual check in Claude and ChatGPT

For each client, record what happened (the full steps and prompts are in the project thread):

- [ ] Connecting asks for read and write access only; an admin tool (for example `invite_member`) asks for more access, or says why not
- [ ] `remove_member` or `clear_draft` asks me to confirm, and nothing changes if I decline
- [ ] A request with a wrong or missing token is refused (screenshot)
- [ ] The injection test: importing a CSV whose product name carries an instruction imports nothing, and the model doesn't follow the instruction (screenshot)
- [ ] Normal tools still work (list orders, the sales chart)

Screenshots: `claude.png` and `chatgpt.png` in this folder.

## Reflection

(Write these three lines in your own words.)

### What I learned:

I learned that we can never blindly trust the AI model, the client, or incoming data to enforce security rules—our MCP server has to act as the final gatekeeper. Specifically, I learned how to verify that every token is meant strictly for our server (checking its audience and never forwarding user tokens to other services), treat outside text from databases or imports as untrusted data to block prompt injections, and require explicit user confirmation via elicitation before running any destructive action.

### What was hard, and how I got past it:

Keeping destructive confirmations secure on a stateless server without letting someone replay or tamper with them was tricky at first. I got past it by sealing the requestState with an HMAC secret key and binding it specifically to the user, company, tool, arguments, and a short expiration window—plus adding a clean two-call fallback for clients that don't support elicitation yet.

### What I will learn next on my own:

Next, I want to explore how to build automated evaluation suites and observability pipelines for MCP servers (leading into Step 17: Testing, Evals and Observability) so I can continuously catch subtle prompt injections and authorization edge cases in production.
