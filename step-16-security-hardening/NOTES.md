https://learn-mcp-step-16.bashartc14.workers.dev/mcp

# Step 16: Security Hardening

## What this step adds

A security review of the whole server (tools, resources, skills, widgets, confirmations,
Durable Objects, queues, Workflow, Tasks and Events), written up in `SECURITY.md`:

- a threat model: assets, attackers, entry points and twelve ranked risks;
- a risk register mapping every risk to its fix and the test that proves it;
- a secret inventory with rotation steps for each one.

The code changes that came out of the review:

- **Per-tool OAuth scopes.** `sales:read` on read tools, `sales:write` on write tools, checked
  with the SDK's `scopeChallenge: requireScopes(...)`. The token's granted scopes arrive as
  `AuthInfo`, built from the claims `requireMcpAuth` already verified. The company role is
  still checked against D1 on every request: a scope says what a client may do, a role says
  what the person may do now.
- **Sealed confirmations for destructive tools** (`remove_member`, `clear_draft`,
  `add_policy_document`). The first call returns a form-mode elicitation that says exactly
  what will happen and asks the user to type the member's email, `CLEAR` or `REPLACE`; the
  retry must carry a `requestState` sealed by `createRequestStateCodec`.
  - Key: the Worker secret `CONFIRMATION_SECRET`, HMAC-SHA256, TTL 300 seconds.
  - `bind` puts in exactly `orgId\0userId\0method` (company, user, `tools/call`), stored as a
    domain-separated HMAC tag, never in clear.
  - The sealed payload carries `{ tool, args: sha256(canonicalJson(arguments)), action }`.
  - A state that is missing, changed, expired, or presented by another user or company is
    refused. Clients without elicitation get a summary and a sealed token instead, and the
    next call must send it back as `confirmationToken`.
- **Authority at run time.** `currentMemberRole()` re-reads the role from D1 (never a cached
  one). The Workflow re-checks the starter before saving the report and before publishing;
  the import consumer re-checks before writing; queue and alarm work with no person behind
  it runs under the Worker's or object's service identity with the least scope.
- **Untrusted text stays data.** Tool results wrap outsider text (sales rows, policy
  passages, product search, member names and emails, CSV failure reasons and file names,
  event payloads, report views) in an `<untrusted_data source="...">` envelope. Stored text
  is only ever a SQL parameter, a compared value or rendered text; no code path turns it into
  a tool call. Widgets render through React, and a test scans them for raw HTML sinks.
- **Audit log.** `public.audit_log` (forced RLS, append-only) records company, user, tool,
  outcome and duration for each `tools/call`, written after the response with
  `ctx.waitUntil`. It has no column for arguments or result text, so it cannot hold secrets
  or full personal data.
- **Rate limits.** 20 write-tool calls per user per minute, and a separate 20 embedding-backed
  calls per minute, both in `UserState`.
- **Secret hygiene.** Logs use only the error name and SQLSTATE; the migration runner no
  longer rethrows the password-bearing SQL error; the embedding script logs the status, not
  the API body.

## Resources

This step's own:

- Worker `learn-mcp-step-16` at https://learn-mcp-step-16.bashartc14.workers.dev
  (deployed 2026-12-21, version `df877b1d-4e6c-4557-ac7b-c3791d434a0e`)
- Durable Object namespace `learn-mcp-step-16_UserState`
- Workflow `learn-mcp-step-16-sales-report`
- KV namespace `learn-mcp-step-16-settings` (`afb32b61f27b4a88ab1f3c640a45427a`)
- Queues `learn-mcp-step-16-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`
- Worker secrets `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET` (names only;
  values are never written here)

Reused from step 15 by choice, because the free-plan limits are reached (10 D1 databases, 10
Hyperdrive configs, Neon branch limit):

- D1 auth database `learn-mcp-step-12-auth`
- Neon branch and both Hyperdrive configs (shared and enterprise)
- No new Neon branch was created; migrations were applied to the shared branch.

`compatibilityDate` stays `2026-12-15`: the pinned `cf` 1.1.0 and
`@cloudflare/vitest-plugin` 1.10.3 bundle a `workerd` that rejects newer dates.

Database migrations applied in this step: `0015_audit_log.sql`, `0016_audit_read_grant.sql`,
`0017_policy_passage_delete_grant.sql`.

## Testing

- `npm run typecheck`: clean.
- `npm test`: 144 tests in 19 files pass.
- `npm run test:db`: 18 tests in 4 files pass against the live Neon branch.

The tests that prove each risk are listed in `SECURITY.md` under **Risk register: fix and
proof**. Highlights: a sign-in redirect cannot inject markup; an injected CSV product name
creates no order and is returned as untrusted data; a confirmation cannot be replayed by
another user or company; an audit entry holds no arguments or result text; a write with a
read-only scope is refused with `403 insufficient_scope`; a foreign Origin is refused.

## Bugs found while hardening

- `remove_member` reported failure after it had actually deleted the membership: Better
  Auth's adapter `delete` returns nothing. It now re-reads the row to decide success.
- `add_policy_document` inserted into a `document` column that does not exist (the table has
  `document_id`) and deleted without a DELETE grant. Fixed the column and granted DELETE
  (RLS-confined).
- The sign-in page reflected the `redirect` parameter into a script without escaping
  `</script>` (reflected XSS). Fixed with a redirect allowlist, `<` escaping and a CSP.
- `hyperdrive.shared.example.json` pointed at the enterprise host placeholder.

## Manual check

In Claude (connector to the URL above) and ChatGPT (custom MCP server):

- [ ] Sign in, choose the company, approve `sales:read` and `sales:write`.
- [ ] "List my recent orders" shows the orders table.
- [ ] "Search our return policy for refunds" cites passages or abstains.
- [ ] "Clear my draft" asks for confirmation; a wrong word changes nothing; `CLEAR` clears it.
- [ ] As an admin, "Remove teammate X" asks to type their email.
- [ ] Audit rows appear: `SELECT tool, outcome, called_at FROM audit_log ORDER BY called_at DESC LIMIT 10;`
- [ ] After removing a test member's membership, their next call is denied.

Screenshots go in this folder as `claude.png` and `chatgpt.png` (not copied from step 15).

## Practice questions

Practice: (write your answers here before opening the answers in the README)

## Known limits

- Webhook delivery still cannot prevent DNS rebinding (a hostname that resolves to a private
  address); the URL checks, no-redirect policy and HMAC signing are the mitigations.
- Open dynamic client registration and email/password sign-up without email verification are
  unchanged; the role check and scopes limit what a token can do.
- Any member of a company can read any member's task or report in that company; this is
  accepted because a manager must read a report to approve it. Cross-company isolation is
  enforced by RLS and tested.
- The task-status widget polls every 3 seconds with no cap.
- Reusing step 15's D1, Neon branch and Hyperdrive configs means step 16 shares its data with
  steps 11-15. The Worker, KV, queues, Workflow and Durable Object are step 16's own.
