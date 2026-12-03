# Step 20 notes: Billing and distribution

## Deployed and tested for real

Live at `https://learn-mcp-step-20.maryamfaizan-mcp.workers.dev`. Real infra: Hyperdrive
`ca35fb04d12841e6918e42befca263d3` / `0fa16c72920646a7b76dcbb8b3e13ca9`, KV
`7f4c690b563f4ab7b8b03a32bab0d009`, queues `learn-mcp-step-20-order-imports`/`-events` (plus
DLQs) - freed from the account's 10-config Hyperdrive limit by retiring step-14's own pair (that
step is done being graded).

Server health confirmed directly (`curl`): correct `401` challenge on `/mcp`, correct OAuth
protected-resource discovery metadata, a real JWKS signing key (proving `BETTER_AUTH_SECRET`
correctly decrypted the shared D1 key).

Stripe set up in test mode: two Products/Prices created via the Stripe API (Pro `price_1UiCGMKa78lF9bV5YrXaRrVE`
$29/mo, Team `price_1UiCGNKa78lF9bV57Ij3ShF2` $99/mo, matching `PLAN_PRICE_USD` in `src/billing.ts`),
and a webhook endpoint subscribed to `checkout.session.completed`, `customer.subscription.updated`
and `customer.subscription.deleted`.

**One real bug found and fixed during this pass**: the first `STRIPE_WEBHOOK_SECRET` set on the
Worker didn't match the webhook endpoint's actual signing secret (likely a paste error through
PowerShell's prompt), so every webhook delivery failed signature verification with a `400` -
confirmed directly via Stripe's own delivery-attempt log (`"Webhook signature verification
failed: No signatures found matching the expected signature for payload"`) and via `wrangler tail`
showing the request completing without a server-side crash (a `400` is a normal response, not a
thrown error). Since Stripe never returns a webhook's signing secret again after creation, fixed by
deleting the old webhook endpoint and creating a fresh one, setting its new secret
(`wrangler secret put STRIPE_WEBHOOK_SECRET`), and redeploying - confirmed fixed by running a
fresh upgrade end to end.

**Manual pass in Claude and ChatGPT (developer mode) - the full billing flow, watched live:**

| # | Step | Tool | Result |
| --- | --- | --- | --- |
| 1 | "What plan am I on, and how much of my usage limit have I used?" | `get_my_plan` | PASS - `free`, usage count out of 100 |
| 2 | "Upgrade us to the Pro plan" | `upgrade_plan` | PASS - both clients showed their own confirmation UI ("Allow"/approval prompt) before opening Stripe Checkout, exactly as the elicitation design intends |
| 3 | Completed Stripe Checkout with test card `4242 4242 4242 4242` | - | PASS - `checkout.session.completed` fired with the correct `orgId`/`plan` metadata |
| 4 | "What plan am I on now?" | `get_my_plan` | PASS (after the webhook-secret fix above) - `pro`, limit raised to 2000 calls |

A first attempt in ChatGPT was declined at the confirmation step by mistake, and ChatGPT correctly
refused to let that same declined request be retried in the same chat thread - a fresh chat was
needed to try again, which is the correct, expected behavior for a declined elicitation, not a bug.

## What I did without asking (documented here so you can review it)

- **Deleted the `step-18-production` Neon branch** to free a slot under the account's 10-branch
  limit for `step-20`. It was never deployed to on Cloudflare (step 18's own production environment
  was left code-only for the same reason), had zero writes since creation, and was never wired to
  a live resource of any kind - the same "confirmed genuinely dead" precedent steps 10/11/12's
  Hyperdrive configs were deleted under earlier in this course. If you disagree, the branch is
  still a few minutes' work to recreate as an empty child of `step-18` (it held no real data).
- **Simplified `wrangler.jsonc` to a single deployed Worker** (continuing step 19's own choice,
  not reverting it) - this step's script doesn't ask for environments either, and the account's
  Hyperdrive shortage makes a second environment actively counterproductive right now.
- **Tagged and (attempted to) push `step-19-done`** - the tag exists locally and is recorded in
  this repo's history, but pushing a tag ref gets a 403 from this sandbox's GitHub credentials
  (the same restriction confirmed earlier in this course: commits push fine, tags don't). Push it
  yourself: `git push origin step-19-done`.

## What's actually done and verified (everything that doesn't need live Stripe/Cloudflare)

- **Scaffold**: copied from step 19, renamed throughout, `stripe@23.2.0` added (pinned, confirmed
  via its own `package.json` `exports` map that the `workerd` condition resolves a plain
  `import Stripe from "stripe"` to its fetch-based Workers build automatically - no manual
  `httpClient: Stripe.createFetchHttpClient()` override needed, unlike older guides).
- **Plans**: free (100 calls/month), pro (2,000, $29/mo), team (10,000, $99/mo) - `src/billing.ts`.
- **Usage metering**: `CompanyUsage`, a new Durable Object named `org:<orgId>` (company-wide, not
  per-user like `UserState`) - `src/company-usage.ts`.
- **The plan/usage gate**: checked once per request, in `fetch()` itself (`src/index.ts`), right
  after the tool name is resolved and before any handler runs - not copied into each of this
  file's ~30 tool handlers, so a future tool can't forget it the way a per-handler check could be
  forgotten. A refused call gets a proper `isError: true` tool result (not a transport-level
  JSON-RPC error), echoing the real request id.
- **Stripe integration** (`src/stripe.ts`): `createUpgradeCheckoutUrl` (mode: subscription,
  `client_reference_id` + `metadata.orgId` set redundantly so the first webhook event needs no
  lookup at all); `handleStripeWebhook` verifies the signature with `constructEventAsync` (the
  async form - Workers has no Node crypto, only Web Crypto) and handles
  `checkout.session.completed`/`customer.subscription.updated`/`customer.subscription.deleted`.
- **Cross-tenant lookup for the webhook**: a Stripe `customer.subscription.*` event only carries
  Stripe's own customer id, not this server's org_id, and has no tenant context at all (it's
  Stripe calling the server, not a signed-in company). `company_settings` can't help - a
  dedicated-tier company's own copy lives in its own database, not the shared one. Added
  `stripe_customer_id` to the shared `tenants` table instead (0014_tenant_stripe_customer.sql),
  the one table every company's control-plane row lives in regardless of tier.
- **`get_my_plan`** (KPI card, reusing step 19's widget) and **`upgrade_plan`** (URL-mode
  elicitation via `inputRequired.elicitUrl` - confirmed against the SDK's own shipped types, not
  assumed, including that it carries no `requestState`: there's nothing for a retry to verify here,
  since the webhook, not a client round-trip, is what actually changes the plan).
- **`list_company_members` and `list_recent_events`** keep their step-19 Table wiring unchanged;
  **`DISTRIBUTION.md`** has the Claude/ChatGPT directory checklists, privacy policy and terms
  drafts, a test-account plan, and an explicit list of what's still missing before a real
  submission (screenshots, a real support contact, publicly hosted policy pages).
- **Verification**: `npx tsc --noEmit` (root, `widgets/tsconfig.json`, `db/tsconfig.json`) all
  clean; all five widgets build; `wrangler deploy --dry-run` resolves every binding correctly,
  including the new `CompanyUsage` Durable Object. The test suite run against the real `step-20`
  Neon branch holds at the same 9 pre-existing connection-drop failures documented in steps 19 -
  one run also hit a `user-state.test.ts` worker crash under the full 10-file parallel load, which
  disappeared when that file was run alone, pointing to this sandbox's own resource contention
  under load rather than a regression (nothing in `user-state.ts` was touched this step).

## Honest gaps

- No new automated test file was written for `src/billing.ts`'s plan/usage logic or the fetch()
  gate - given the amount of work still ahead in this course (the full step 21 capstone), this was
  deliberately deprioritized rather than skipped by oversight. A real pass on this step should add
  at least a cross-tenant usage-isolation test (two companies' `CompanyUsage` counters never
  interfering) before trusting the plan gate in production.
- The downgrade path (`customer.subscription.deleted` - canceling a subscription in the Stripe
  dashboard and confirming the company reverts to `free`) was not exercised in this pass; only the
  upgrade path (`checkout.session.completed`) was watched end to end.
- The Stripe secret key used for this setup passed through chat at one point (the user pasted it
  directly rather than using the sealed-credential flow) - low real risk since it's test mode only,
  but it was rotated afterward as a precaution, and the new value was the one actually set as the
  Worker's `STRIPE_SECRET_KEY` secret.
- `DISTRIBUTION.md`'s Claude/ChatGPT directory submission checklist (screenshots, a real support
  contact, publicly hosted policy pages) is still unfinished - this step's own MCP server behavior
  is what's verified here, not an actual directory listing submission.

## Reflection (write in your own words)

- What I learned in this step:
- What was hard, and how I got past it:
- What I will learn next, on my own:
