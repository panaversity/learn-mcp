Live `/mcp` URL: **https://learn-mcp-step-20.learn-mcp-step-14.workers.dev/mcp** (deployed 2026-12-10)

# NOTES - Step 20: Billing and Distribution

## Live server

- Worker `learn-mcp-step-20` at `https://learn-mcp-step-20.learn-mcp-step-14.workers.dev` (Version ID `540ef9cf-80b2-4ede-ac2a-fef9ac6351cd`). Sign-in page: `/sign-in`.
- Own resources: D1 `learn-mcp-step-20-auth` (`80d4e77a-f0ed-4a95-a692-9f4369304ce9`, auth migrations applied), KV `learn-mcp-step-20-settings` (`ae82f2049e4c494a9bbf6c532900a7a3`), Hyperdrive `learn-mcp-step-20` (`749a4c9176cd4269aa2453db53d86d61`, query caching OFF) in front of Neon branch `step-20` (`br-ancient-snow-bepxcuor`, project `calm-glade-28441733`; all 12 migrations applied, including `0011_billing.sql`).
- Durable Objects `UserState` and `UsageMeter` (SQLite-backed; free plan). No custom domain: the Cloudflare account owns no zone, so the Worker runs on its `workers.dev` hostname.
- Secrets set with `wrangler secret put`: `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`. Stripe is in **test mode**: products "Stockroom Pro" ($20/mo) and "Stockroom Team" ($99/mo) with recurring monthly prices, wired into `plans.stripe_price_id`; webhook endpoint `we_1Ul9uuIwOoXGzuTefuTpFKON` sends checkout and subscription events to `/webhooks/stripe`.

## What was implemented

- **Plans (free/pro/team)** with per-plan **monthly limits stored in Neon** (`db/migrations/0011_billing.sql`; `plans` seeded; per-company state in `company_billing`, org-scoped + RLS forced). Limits are a starting point, not a claim; tune to real costs. One "usage unit" per tool call (extra weight for `add_policy_document`; see `usageUnits()`); UTC calendar month.
- **Plan check on EVERY tool call** (`src/billing/gate.ts`): fresh plan from Neon; atomic reserve in **Durable Object `org:<orgId>`** (`UsageMeter`); on limit, a clear recoverable message + upgrade link (dropped in `LISTING_MODE=chatgpt`); the call does not run. `get_my_plan` + `upgrade_plan` are usage-exempt recovery tools (upgrade is owner/admin only). A cancellation stops queued work at the next run-time check.
- **`get_my_plan`** + small `ui://my-plan` widget; **no checkout inside**.
- **Stripe TEST MODE** (`src/billing/stripe.ts`; `fetch`, no SDK): server-side Checkout session for the signed-in company, session id stored against the company in Neon; plan applied **only on webhook**; URL-mode elicitation to Checkout with a plain-link fallback; sealed `requestState`; not registered in ChatGPT-listing mode.
- **Webhook `POST /webhooks/stripe`**: signature verified on the raw body; org resolved from OUR stored record through the narrow `SECURITY DEFINER` lookups (never event metadata); tenant set before changing the plan; event id stored once; out-of-order events ignored.
- **Costly-action confirmation** (form-mode elicitation stating usage share) for `add_policy_document`.
- **ChatGPT-listing setting** `LISTING_MODE=chatgpt`: keeps limits, drops the upgrade link and `upgrade_plan` (see `DISTRIBUTION.md`).

## Local checks (2026-12-10)

- `npm run typecheck`: passes.
- `npm test` against a disposable local Postgres 17 + pgvector (Docker): **201 passed, 0 skipped, 24 files** (billing attack tests, RLS / cross-tenant isolation, order imports, events, MCP integration).
- Fixed while verifying: ambiguous `content` column in `search_sales_policy` (same bug step 18 had); missing bigserial sequence grant in `0010_events.sql`; the RLS test now allows exactly the two narrow billing `SECURITY DEFINER` lookups; migration `0012_order_imports.sql` was recorded as applied on the branch because its identical SQL was already applied there as `0011_order_imports.sql`.
- `npm run test:workers`: not run here (Windows module-resolution issue with the Cloudflare vitest plugin; run in CI).

## Checks after deploy

- `/mcp` without a token: 401 with `WWW-Authenticate` pointing at `/.well-known/oauth-protected-resource/mcp` (200).
- `/sign-in`, `/sign-up`, `/consent`, `/select-company`: 200 HTML (the OAuth pages were ported from step 18; the step-20 copy was missing them).

## Known limitations / what's still missing

- Stripe test mode is now configured on the deployed Worker (prices + webhook endpoint, see above), but **no real test-mode purchase has been completed yet**: open the connector, call `upgrade_plan`, pay with test card `4242 4242 4242 4242` on Stripe's page, and confirm the webhook applies the plan. A Stripe key had been pasted into `.dev.vars.example` (a committed file); it was moved to the git-ignored `.dev.vars` and the example restored to placeholders before anything was committed.
- Screenshots are committed in this folder: `claude.png`, `claude1.png`, `chatgpt.png` to `chatgpt5.png` (plan/usage widget, Stripe upgrade flow, and tool calls after upgrading). The project defence is still to be recorded.
- See `DISTRIBUTION.md` "What's still missing" for the directory-submission gaps (legal review, test account, widget polish).

## Practice questions

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 A, 7 C, 8 D, 9 D, 10 A

## Reflection

- What I learned: a paid plan is only real if the server enforces it - the plan check and the per-company usage counter run on every tool call, and Stripe only reports what happened; the model or widget never decides.
- What was hard and how I got past it: wiring real Stripe test mode end to end - prices, the webhook endpoint, the secrets, and making the plan change only on a verified webhook - while the deploy also needed the OAuth pages and the same SQL/sequence fixes as earlier steps; running the full suite against a real Postgres exposed each problem as a concrete error I could fix.
- What I will learn next on my own: how to design pricing from real Cloudflare and Neon costs, and how to put billing changes behind CI with gradual rollout.
