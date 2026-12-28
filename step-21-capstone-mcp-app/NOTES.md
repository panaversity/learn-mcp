# Notes

- Deployed Worker URL: `https://learn-mcp-step-21.learn-mcp-step-14.workers.dev/mcp` (latest Version ID `e1d748bd-c7f9-4334-a16f-b393ddc9d4b9`), on its own Neon branch `step-21-demo` (`br-frosty-rice-bearlgtq`) through Hyperdrive `learn-mcp-step-21-demo` (`fcc5490fdd6a4921bd4801b3eb199078`, caching off), D1 `learn-mcp-step-21-auth`.
- Client evidence: real screenshots are in this folder (see "Client evidence" below).
- Video walkthrough (demo/defence): https://youtu.be/YtzIf-X3omU
- Verified (2026-12-11): the Worker is live (`/mcp` challenges unauthenticated calls, `/api/auth/jwks` serves the signing key), typecheck passes, and `npm test` is 221 passed / 1 skipped.
- Company/tenant note: D1 holds two Better Auth orgs (one per account); the seeded demo data in the bound Neon branch belongs to `Nkn6ZY2ngsvC7kfxaTetyMf3Qd2uOrv2` (demo Alpha) plus `org-demo`, `org-demo-beta` and `org-other`. A connector signed in with an org that is not in that branch (verified with `7iLqYFb0xPY3N5CGF2BAzj7wC8jPLWX2`) correctly sees empty results. Neon's `neondb_owner` has BYPASSRLS, so owner-side checks cannot prove RLS - use the connector role.
- Extras chosen (at least 2):
  - `reference-data-and-starter-prompts` (extra): `inventory://suppliers` and `inventory://catalog` read-only resources plus a `weekly_stock_check` starter prompt. Tenant-scoped via `forTenant` (no org/user input). Fallback: the same data is available through `list_inventory`/supplier tools for clients without resources/prompts support.
  - `weekly-reorder-review-skill` (extra): shared `weekly-reorder-review` skill plus a per-company `company-playbook` (reorder rules + approvers) stored as plain quoted data, admin-only `update_company_playbook`. Per-company content is private-cached; the company comes from the signed-in token only. Fallback: the weekly-stock-check prompt and tools still work without the Skills extension.

## Client evidence

Video walkthrough: [https://youtu.be/YtzIf-X3omU](https://youtu.be/YtzIf-X3omU)

Real captures from the connected MCP app.

### Claude

![Claude connector screenshot](claude.png)
![Claude connector screenshot](claude1.png)
![Claude connector screenshot](claude2.png)

### ChatGPT

![ChatGPT connector screenshot](chatgpt.png)
![ChatGPT connector screenshot](chatgpt1.png)
![ChatGPT connector screenshot](chatgpt2.png)

## Why omitted / trade-offs
- Durable Objects / Queues / Workflows / Tasks / live sync: not needed for the single-manager inventory core; would add bindings/cost/failure modes. The reorder form is a draft (never auto-sent); real send/approval workflow is a justified next extra.
- Payments: out of scope for this inventory product; would require Stripe secrets and billing UI.
- Generative UI beyond 4 widgets: kept to the required inventory views to stay within the small approved widget set.

## Required reading: what I would sell first

The service I would sell first is the reorder draft, not the dashboard or the search. A distributor's operations manager already reorders every week, and turning a low-stock alert into a ready-to-approve purchase order is the one workflow where the app saves measurable time instead of only showing data. The buyer is the operations manager (or the owner) of a small distributor with one to five warehouses, who still wants to approve every order before it is sent. I would price it at **$0.75 per accepted draft purchase order**, with a $99 monthly minimum and 20 free drafts, because one draft costs a Worker request plus a few small D1 and Neon queries (well under $0.05 at this scale) while replacing roughly half an hour of manual supplier lookup and line entry. This is a proposal to test in discovery, not an agreed price: `CLIENT.md` records that no commercial agreement or confirmed pricing exists yet.

## Security review
- Tenant identity comes only from the verified caller/token (`caller.orgId` / `tenant.ts`); no org/user IDs accepted as tool input.
- Business tables have forced RLS (`db/migrations/0006_row_level_security.sql`, `0012_inventory.sql`); tenant context set per transaction via `forTenant`.
- Secrets are not committed (`.dev.vars` git-ignored; secrets via `wrangler secret put`).
- Confirm-before-write: `create_purchase_order` / `receive_stock` / `adjust_stock` are drafts/explicit writes with confirmations in the UI flow; destructive admin actions remain role-gated.

## What still needs real-world verification (cannot be fabricated)
- Real client discovery/demo/acceptance notes in `CLIENT.md` and a real monthly price decision.
- A recorded eval run: `evals/inventory-intents.json` defines the expected tool and screen per prompt, but no model or client run has been recorded yet.

## Evaluation status (2026-12-11)
- `evals/inventory-intents.json`: 25 defined cases (25 unique IDs); 6/6 expected tool names and 4/4 screen URIs validated against the implementation.
- Executed: 0; passed: 0; failed: 0; skipped: 25 (not executed; evaluation runner unavailable).
- Blocker: no automated MCP client/model evaluation harness exists for this file.
- Next action: run the 25 prompts through real Claude/ChatGPT clients and record the actual selected tools, screens and outcomes.
- Data safety: no production database was accessed during this evaluation audit. A separate earlier tenant-isolation investigation queried the demo database branch using read-only SELECT statements in a read-only session.
- No evaluation results are claimed until actual execution is completed.

## Practice answers (with AI help)
1. C  2. D  3. A  4. C  5. B  6. D  7. A  8. B  9. D  10. A

## Reflection
- Learned: shipping a capstone means proving the core loop (list low stock -> explain -> draft PO) plus tenant isolation, not adding features.
- Hardest: keeping identity tenant-scoped everywhere (tools/widgets/skills/resources) and making DB-backed tests skip cleanly when local Postgres isn't running.
- Next: record the demo and defence videos, run the intent eval in real clients, and collect client acceptance.
