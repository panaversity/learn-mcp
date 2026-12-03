# Distribution: directory submissions for Claude and ChatGPT

This step's own prompt 5: read Claude's Connectors Directory submission and review-criteria docs,
the `build-mcp-app` skill's directory checklist, and OpenAI's app submission guide, then write up
what a real submission needs. Nothing here has actually been submitted - see "What's still
missing" at the end before treating this as ready to send.

## Claude Connectors Directory checklist

Based on [Claude's submission docs](https://claude.com/docs/connectors/building/submission) and
[review criteria](https://claude.com/docs/connectors/building/review-criteria), plus this repo's
own vendored `build-mcp-app` skill's directory checklist (`.claude/skills/build-mcp-app/`):

- [ ] Server reachable over Streamable HTTP at a stable, public `https://` URL - `MCP_BASE_URL`
      once this step is deployed for real.
- [ ] OAuth 2.1 sign-in works end to end for a brand-new user with no prior account (this server's
      sign-up flow, confirmed working in steps 4 through 19's own testing).
- [ ] Every tool has a clear name, description and input schema written for the model, not just a
      human reading the code (AGENTS.md's own coding convention, already followed throughout).
- [ ] Destructive tools (`remove_member`, `approve_report`, `upgrade_plan`) have correct
      `annotations` (`destructiveHint`, `readOnlyHint` where it applies) and, for the genuinely
      destructive ones, a confirmation step (step 16's `requireConfirmation`).
- [ ] No tool call can affect another company's data - this step's own cross-tenant test suite
      (inherited from step 7 on) must pass against the real deployed server, not just locally.
- [ ] Widgets (step 9/19) render correctly and respect host theming - confirmed per-widget in the
      manual pass, not assumed from local review.
- [ ] Privacy policy and terms of service, both publicly reachable (see drafts below - these need
      a real URL to link from the directory listing, not just files in this repo).
- [ ] A support contact or process for a user who has a problem with the connector.
- [ ] Screenshots of the connector in actual use in Claude (see "Screenshots" below).

## ChatGPT app directory checklist

Based on [OpenAI's app submission guide](https://developers.openai.com/apps-sdk/deploy/submission):

- [ ] Same OAuth/MCP server requirements as Claude's list above - one server serves both clients.
- [ ] Widget rendering confirmed specifically in ChatGPT, not assumed from the Claude pass - MCP
      Apps support differs by client and by release (this step's README's own named risk, and the
      [extensions client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)
      is the source of truth for what's actually supported where, as of submission time).
- [ ] App name, description and icon suitable for ChatGPT's own listing format (separate from
      whatever a Claude Connectors Directory listing uses - check both before assuming one asset
      set covers both).
- [ ] Billing disclosure: the directory listing states plainly that this is a paid service with
      free/pro/team tiers, not something a user discovers only after hitting a limit.

## Privacy policy (draft)

> **Privacy policy for [your company name]'s sales server connector**
>
> We store the business data you give us (customers, orders, products) and your company's
> settings, scoped to your company only - no other company using this connector can see it, by
> design (row-level security on every table, enforced on every request).
>
> We store your sign-in identity (email, name) to authenticate you, and your company's
> subscription status with Stripe (plan name, Stripe customer and subscription ids) to bill you
> correctly. We never store your payment card details - Stripe's own Checkout page collects those,
> never this server.
>
> We log which tool was called, by which company, and whether it succeeded - never the arguments
> or the response content, which can carry your own business data (see `OBSERVABILITY.md`).
>
> We do not sell or share your data with third parties, other than Stripe (for billing) and
> Cloudflare/Neon (our infrastructure providers, who host the data but do not use it).
>
> Contact: [your real support email - REPLACE before publishing].

**This draft is not a substitute for real legal review** - it describes what this specific
server's code actually does (true as of this step), but a real submission should have a lawyer
or a proper privacy-policy generator confirm it covers every applicable jurisdiction's
requirements (GDPR, CCPA, etc.), which this draft does not attempt to.

## Terms of service (draft)

> **Terms of service for [your company name]'s sales server connector**
>
> This service is provided on the plan you've subscribed to (free, pro or team), each with its
> own monthly usage limit, billed in advance through Stripe. Exceeding your plan's limit pauses
> further tool calls until the next billing period or an upgrade - we will not silently charge you
> more.
>
> You may cancel at any time; your plan reverts to free at the end of the current billing period
> (Stripe's own subscription-cancellation behavior, not something this server overrides).
>
> We provide this service "as is" during this course's development - see the status banner on
> this step's own `README.md` for what "under development" means for a real production
> commitment.
>
> Contact: [your real support email - REPLACE before publishing].

Same caveat as the privacy policy: this is a draft grounded in the real plan/billing mechanics
this step builds, not a finished legal document.

## Test account plan for reviewers

A directory reviewer needs a working account without needing their own Stripe test-mode setup:

1. Create a dedicated test company by signing up a fresh email (e.g.
   `reviewer+claude@yourdomain.example`) - this server gives every new sign-up its own personal
   company automatically (step 4), so no extra provisioning step is needed.
2. Seed it with a few orders (`db/seed-my-company.ts`, already in this repo) so `list_orders`,
   `get_sales_summary` and `get_dashboard_overview` all have real data to render, not empty states.
3. Either leave the test company on the free plan (reviewers can still see `get_my_plan` and the
   limit-reached message once they've made 100 calls) or, if a reviewer specifically needs to see
   a paid plan's widgets, upgrade it once yourself in Stripe's test-mode dashboard (never live
   mode) and hand over the signed-in session rather than Stripe credentials.
4. Document the test account's email in the actual submission form - never commit it here, since
   this file is public in your fork.

## Screenshots

**Still pending** - these need the server actually deployed and connected in both clients first
(see `NOTES.md`). What's needed once it is:

- [ ] Claude: `get_my_plan`'s KPI card showing a company's current plan and usage.
- [ ] Claude: a usage-limit-reached message (the text `planLimitResponse` in `src/index.ts`
      returns), captured by actually exhausting a test company's free-plan limit.
- [ ] Claude: `upgrade_plan`'s URL-mode elicitation prompting to open Stripe Checkout.
- [ ] ChatGPT: the same three, to show both clients actually work, not just one.

## What's still missing before this could really be submitted

- Everything in "Screenshots" above.
- A real, publicly reachable URL for the privacy policy and terms drafts above (a GitHub Pages
  page off this fork, or any static host - not attempted here).
- A real support contact (the `[REPLACE before publishing]` placeholders above).
- The server itself needs to actually be deployed and pass its own submission checklist's live
  checks (tenant isolation against the real deployed server, not just locally) - see `NOTES.md`
  for the exact blocker and the commands to unblock it.
- Neither directory has actually been contacted; this document prepares the materials a real
  submission would need, it does not submit anything.
