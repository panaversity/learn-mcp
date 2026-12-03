# Distribution: directory submissions for Stockroom

The same structure step 20 used, applied fresh to Stockroom. Nothing here has actually been
submitted - see "What's still missing" before treating this as ready to send.

## Claude Connectors Directory checklist

- [ ] Server reachable over Streamable HTTP at a stable, public `https://` URL - pending real
      deployment (see NOTES.md).
- [ ] OAuth 2.1 sign-in works end to end for a brand-new user, including through a company's own
      SSO provider where one is configured (the `sso()` plugin is wired in but untested against a
      real identity provider - see SECURITY.md).
- [ ] Every tool has a clear name, description and input schema written for the model.
- [ ] Destructive tools (`approve_purchase_order`, `remove_member`, `upgrade_plan`) have correct
      annotations and, for the genuinely destructive one (`approve_purchase_order`), a
      confirmation step.
- [ ] No tool call can affect another company's data - `test/tenancy.test.ts` passes against the
      real Stockroom Neon project, with both a shared-tier and a dedicated-tier company.
- [ ] Widgets (Table, Form, KPI card, Report) render correctly and respect host theming.
- [ ] Privacy policy and terms of service, both publicly reachable.
- [ ] A support contact or process.
- [ ] Screenshots of at least three different screens chosen from intent (this step's own
      submission checklist asks for this explicitly).

## ChatGPT app directory checklist

- [ ] Same OAuth/MCP server requirements as above.
- [ ] Widget rendering confirmed specifically in ChatGPT.
- [ ] App name, description and icon suitable for ChatGPT's own listing format.
- [ ] Billing disclosure: plans and limits stated plainly, not discovered only after hitting one.

## Privacy policy (draft)

> **Privacy policy for Stockroom**
>
> We store the business data you give us (products, suppliers, stock movements, purchase orders)
> and your company's settings, scoped to your company only - row-level security on every table
> enforces this on every request, and a cross-tenant test suite proves it.
>
> We store your sign-in identity to authenticate you (email and name, or your company's own
> identity provider's profile if SSO is configured), and your company's subscription status with
> Stripe (plan name, Stripe customer and subscription ids). We never store your payment card
> details - Stripe's own Checkout page collects those.
>
> We log which tool was called, by which company, and whether it succeeded - never the arguments
> or response content, which can carry supplier names, product descriptions or other business
> data.
>
> Contact: [your real support email - REPLACE before publishing].

Not a substitute for real legal review - see step 20's own DISTRIBUTION.md for the same caveat,
which applies here unchanged.

## Terms of service (draft)

> **Terms of service for Stockroom**
>
> Provided on the plan you've subscribed to (free, pro or team), each with its own monthly usage
> limit, billed in advance through Stripe. Exceeding your limit pauses further tool calls until
> the next billing period or an upgrade.
>
> You may cancel at any time; your plan reverts to free at the end of the current billing period.
>
> Provided "as is" during this course's capstone - not a production commitment.
>
> Contact: [your real support email - REPLACE before publishing].

## Test account plan for reviewers

1. Sign up a fresh email - every new sign-up gets its own personal company automatically.
2. Seed it with a few suppliers, products and purchase orders (`db/seed-my-company.ts`, pending
   the domain update noted in NOTES.md's honest gaps) so every screen has real data to render.
3. Leave it on the free plan, or upgrade it once in Stripe's test-mode dashboard if a reviewer
   specifically needs to see a paid plan's widgets.

## Screenshots

**Still pending** - needs the server deployed and connected in both clients first. What's needed:

- [ ] `list_products` rendering as a table, with at least one low-stock row visible.
- [ ] `new_purchase_order_form` rendering as a form.
- [ ] `get_dashboard_overview` or `get_my_plan` rendering as a KPI card.
- [ ] `approve_purchase_order` or `get_import_status` rendering as a report card.
- [ ] The same four, in ChatGPT.

## What's still missing before this could really be submitted

- Everything in "Screenshots" above.
- A real, publicly reachable URL for the privacy policy and terms drafts.
- A real support contact.
- Live deployment and the full manual Claude/ChatGPT pass - see NOTES.md for the exact commands.
- SSO configured against a real client identity provider - the plugin is wired, nothing more.
- Neither directory has actually been contacted.
