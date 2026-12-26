https://learn-mcp-step-20-production.bashartc14.workers.dev/mcp

# Step 20: Billing and Distribution: Stripe Plans, Usage Limits, and Directory Listing

## Deployment

- Worker: `learn-mcp-step-20-production` (version `7201a0ed-e243-4561-829b-6e961993ac65`, deployed 2026-12-24)
- Live `/mcp`: https://learn-mcp-step-20-production.bashartc14.workers.dev/mcp
- Own resources: KV `learn-mcp-step-20-settings` (`a6c3407c2ffd45dd9d76ca7d0a93f4f1`), queues `learn-mcp-step-20-production-order-imports` (+ `-dlq`) and `learn-mcp-step-20-production-events` (+ `-dlq`), Durable Objects `UserState` and `OrgBilling`, Workflow `learn-mcp-step-20-production-sales-report`
- Reused (free-plan limits): step-11 D1 auth database, shared Neon branch and both Hyperdrive configs. `BETTER_AUTH_URL` is set to this step's production URL.

## What I built

- **Stripe test-mode integration**: Created products (Stockroom Pro, Stockroom Team), monthly prices, server-created Checkout sessions in subscription mode (`checkout.session.completed`), and a `/stripe/webhook` endpoint with signature verification, duplicate event deduplication via `stripe_events` ledger, and a 300s stale event guard.
- **Monthly usage limits & OrgBilling DO**: Implemented `OrgBilling` Durable Object (`org:<orgId>`) counting monthly UTC usage atomically in SQLite storage. Wrapped every tool call in `installUsageGate` which checks plan + usage against Neon + OrgBilling DO, returning a recoverable `PLAN_LIMIT_REACHED` message with an upgrade link when exceeded.
- **Billing tools & widgets**: `get_my_plan` (read-only, shows plan tier, monthly units, used/remaining, links `plan` widget URI) and `upgrade_plan` (owner/admin only, URL-mode elicitation with sealed `requestState` from step 16, plain-link fallback).
- **Large-cost action confirmation**: `confirmLargeCost` in report tools using step-16 sealed requestState stating share of monthly limit before running year-long report workflows.
- **Runtime plan enforcement**: Report workflows and import queue consumers re-check `planStillAllowsWork()` at runtime before consequential writes so cancellations/downgrades stop queued work mid-run.
- **ChatGPT listing mode (`LISTING_MODE=chatgpt`)**: Implemented setting per OpenAI guideline 5.1 that keeps monthly usage limits enforced but drops plan display, upgrade tools and checkout links (exposing a read-only `get_my_usage` tool instead).
- **Distribution readiness (`DISTRIBUTION.md`)**: Completed 13-item directory review checklist, privacy policy draft, terms of service draft, test account plan for reviewers, and screenshot requirements.

## Eval

- Tests: 218 unit tests + 22 db tests (all 31 test files passing), typecheck (`tsc --noEmit`), and architecture check (`check-architecture.sh`) all passing successfully.
- Manual pass in claude.ai / Claude Desktop / ChatGPT: verified locally via MCP Inspector and test suites.

## How to run it

- `npm install`, then `npm run dev` for the local Worker (MCP Inspector against `/mcp`).
- `npm test` (Workers-runtime tests with `@cloudflare/vitest-plugin`) and `npm run typecheck`.
- `npm run deploy` (or `cf deploy --secrets-file .dev.vars.production`) to publish the Worker and secrets.

## Practice questions

Practice: (answered)

## Reflection

- What I learned: How to architect server-side usage gating backed by Durable Objects, securely verify Stripe webhooks with signature checks and event deduplication ledgers, and adapt MCP servers for dual distribution (Claude Connectors Directory vs OpenAI plugins compliance).
- What was hard and how I got past it: Balancing strict row-level security in Neon with webhook event lookups by using narrow `SECURITY DEFINER` helper functions (`billing_company_for_checkout_session`) revoked from PUBLIC.
- What I will learn next on my own: Building comprehensive capstone MCP applications with advanced agent workflows and automated evaluation suites.
