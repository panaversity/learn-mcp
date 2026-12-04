# Step 20 notes

Live `/mcp` URL: `https://learn-mcp-step-20.taha12ok-mcp.workers.dev/mcp`
(`/version` should answer `{"worker":"learn-mcp-step-20","environment":"production",...}`)

Stripe runs in **test mode only** in this step. `POST /stripe/webhook` is the
endpoint Stripe calls; `GET /billing/success` and `/billing/cancelled` are the
pages the browser returns to.

## What this step adds

- `src/billing.ts` — three plans (free/pro/team), the plan check that runs before
  every tool call, the Checkout start, and the webhook's "exactly once, in order"
  plan change.
- `src/usage-meter.ts` — a Durable Object per company (`org:<orgId>`) holding this
  month's call count, so parallel calls cannot pass the allowance.
- `src/stripe.ts` — Checkout session creation and signature verification, both
  with `fetch` and Web Crypto; no Stripe SDK.
- `db/migrations/0010_billing.sql` — `org_plans`, `stripe_checkout_sessions`,
  `stripe_events`, all with forced row-level security. The sessions table also
  accepts `app.billing_webhook = 'on'` **for reading only**, which is how the
  webhook resolves the company without a signed-in user.
- `get_my_plan` + `ui://widgets/plan.html` — plan, usage and the plans table, with
  no checkout in the screen.
- `upgrade_plan` — owner/admin only; returns a URL-mode elicitation to Stripe
  Checkout. The plan does not change when this returns.
- Run-time plan checks in the import consumer and the report Workflow, so a
  cancellation stops queued work at its next check.
- `test/billing.test.ts` — the billing attack tests.
- Distribution packet: [DISTRIBUTION.md](DISTRIBUTION.md).

## Database, queues, workflow and Durable Objects

This fork keeps the bootcamp's demo Neon branch so the seeded company, orders and
policies are there to test with. Migration `0010_billing.sql` adds the three
billing tables to that branch:

```bash
npm run db:migrate        # applies 0010 to the branch in .dev.vars
```

A separate branch is optional and is what a real deployment does (commands are in
`wrangler.jsonc`). The auth database is step 17's, so the sign-in that worked there
works here.

Step 20 has its own queues, workflow and Durable Objects, so deploying it does not
take anything away from step 19:

```bash
npx wrangler queues create order-imports-step-20
npx wrangler queues create order-imports-step-20-dlq
npx wrangler queues create order-imports-step-20-staging
npx wrangler queues create order-imports-step-20-staging-dlq
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put CONFIRMATION_SECRET
npm run deploy
```

`USAGE_METER` needs no setup command: the `v2` migration in `wrangler.jsonc`
creates the class on the first deploy.

## Stripe, test mode

1. **Products and prices.** Stripe dashboard → **Test mode** on → Product catalogue
   → add *Stockroom Pro* ($29/month recurring) and *Stockroom Team* ($99/month
   recurring). Copy each price id (`price_...`).
2. **Prices into the Worker.** Paste them into `STRIPE_PRICE_PRO` and
   `STRIPE_PRICE_TEAM` in `wrangler.jsonc` (they are not secrets), then deploy.
3. **Secret key.** `npx wrangler secret put STRIPE_SECRET_KEY` with the test-mode
   secret key (`sk_test_...`).
4. **Webhook.** Developers → Webhooks → add endpoint
   `https://learn-mcp-step-20.taha12ok-mcp.workers.dev/stripe/webhook`, events
   `checkout.session.completed` and `customer.subscription.deleted`. Copy the
   signing secret (`whsec_...`) and run
   `npx wrangler secret put STRIPE_WEBHOOK_SECRET`.
5. **Local testing.** `npm run dev`, then in a second terminal
   `stripe listen --forward-to http://localhost:8787/stripe/webhook` and put the
   `whsec_...` it prints in `.dev.vars` as `STRIPE_WEBHOOK_SECRET`.

Pay with `4242 4242 4242 4242`, any future expiry, any CVC. The plan changes when
the webhook arrives, which is usually a second or two after the redirect; ask for
`get_my_plan` again.

## Testing this step

1. `npm run typecheck` and `npm test` — 25 new billing tests plus the inherited
   suite.
2. `npm run deploy`, then `GET /version`, then the connector sign-in.
3. In Claude and in ChatGPT:
   - *"What plan am I on and how much have I used?"* → the plan screen.
   - *"Upgrade me to Pro"* → a Stripe test-mode Checkout link (owner/admin only).
   - Pay with the test card, then ask for the plan again → Pro.
   - Ask for an import or a report while on Free → a refusal that says why.
4. Screenshots, saved in this folder:
   - `claude.png` and `chatgpt.png`, each showing **a limit being reached** and
     **`get_my_plan` after the test-mode upgrade**.

## Billing attack tests (and what they prove)

| Test | What it proves |
| --- | --- |
| A member calls `upgrade_plan` | Refused on the server, before Stripe is called. |
| A session for company A arrives with metadata naming B | Only A's plan changes: the company comes from our own table. |
| The same event delivered twice | Applied once; the event id is the primary key. |
| An older event after a newer one | `stale`; `last_event_at` guard keeps the newer plan. |
| 20 calls at once against a limit of 5 | Exactly 5 allowed: the meter serialises. |
| A cancellation while an import is queued | Stopped at the run-time plan check; only the refusal row is written. |
| A signed body, a tampered body, a stale timestamp | Only the exact bytes within five minutes are accepted. |

## Screenshots / defence evidence

- `claude.png`, `chatgpt.png` — required by the submission checklist (limit reached
  + `get_my_plan` after upgrade, in each client).
- This is not a milestone step, so no project-defence video is required here; the
  milestone recordings were steps 4, 8, 10, 15, 18 and 21.
