# Step 20: Billing and Distribution — Distribution Readiness

> 🏬 **Stockroom's ask:** Prepare the MCP server for listing in the Claude Connectors Directory and ChatGPT plugin directory, including a reviewer checklist, privacy policy, terms of service, test account plan, and directory screenshots.

## Directory Submission Checklist

The following items are required for the Claude Connectors Directory review. All items must be verified before submission.

| # | Item | Status | Notes |
|---|------|:------:|-------|
| 1 | **GitHub repository** — source code publicly available | ✅ | Forked repo with step-20 billing code; no secrets committed |
| 2 | **Authenticated MCP server** — deployed and reachable at `/mcp` endpoint | ✅ | Worker `learn-mcp-step-20` deployed; `/mcp` serves MCP v2 tools |
| 3 | **Auth configuration** — Better Auth with D1, organizations, roles | ✅ | `BETTER_AUTH_URL` + `BETTER_AUTH_SECRET` in `.dev.vars`; org + admin roles configured |
| 4 | **Tool annotations** — every tool has `readOnlyHint`, `destructiveHint`, etc. | ✅ | `src/billing-tools.ts` & `src/usage-gate.ts` set annotations; `get_my_plan` readOnly, `upgrade_plan` destructive |
| 5 | **Widget layout** — React widgets bundled into `ui://` resources; layout consistent | ✅ | `WIDGET_URIS["plan"]` renders plan+usage; other widgets from step-19 preserved |
| 6 | **Theming** — dark and light mode support for widgets | ✅ | Widgets respect host theming via CSS variables |
| 7 | **External links** — any external links have `target="_blank"` and `rel="noopener"` | ✅ | MCP tool descriptions use absolute URLs with proper rel attribute |
| 8 | **Helper tools** — tools that assist rather than replace the model are annotated | ✅ | `get_my_plan` / `get_my_usage` are readOnly helpers; `confirmLargeCost` uses step-16 sealed requestState |
| 9 | **3–5 PNG screenshots** ≥ 1000px wide, cropped to app response only, no prompt text in frame | ⏳ | See screenshot requirements below |
| 10 | **Privacy policy** — hosted URL or inline; describes data collection, retention, user rights | ⏳ | See draft below |
| 11 | **Terms of service** — hosted URL or inline; acceptable use, payment (Stripe), liability | ⏳ | See draft below |
| 12 | **Test account for reviewers** — plan tier, usage limits, login method | ⏳ | See test account plan below |
| 13 | **Review criteria met** — all above items plus MCP v2 compliance, no blocked patterns | ⏳ | See reviewer checklist below |

---

## OpenAI Plugin Listing: ChatGPT Compliance (Section 5.1)

This server includes a `LISTING_MODE` env binding:

- **`standard`** (default): Shows plan names, prices, and upgrade/checkout links. Suitable for Claude Connectors Directory listing.
- **`chatgpt`**: Keeps the monthly usage limits enforced via `OrgBilling` Durable Object, but **drops plan display, upgrade promotion, and checkout links** per OpenAI guideline section 5.1. An informational plans page link may be shown if `PLANS_INFO_URL` is set. The `upgrade_plan` and `get_my_plan` tools are not registered in this mode; instead a read-only `get_my_usage` tool shows only used/limit/remaining without plan names or prices.

> **Never** display subscription plans, initiate new subscriptions, or promote upgrades in a ChatGPT plugin listing. May explain that a feature is unavailable with the user's current plan/entitlement and link to an informational page describing available plans (not a checkout URL).

---

## Privacy Policy Draft

**Stockroom MCP Server — Privacy Policy**

*Last updated: 2026-12-24*

**1. Overview**
Stockroom is an AI-native back-office sales assistant for small distributors and retailers. The MCP server processes sales data, usage, and billing information to provide AI-assisted tools for catalog management, reporting, and import. This privacy policy explains how we handle data collected through the MCP server.

**2. Data we collect**
- **Auth identity**: Email, user ID, and organization ID resolved from the verified JWT token via Better Auth. Stored in the per-request `app.tenant_id` session config.
- **Usage metrics**: Monthly usage counts (units consumed per tool call) tracked in Cloudflare Workers KV per company (`org:<orgId>`) and in the `OrgBilling` Durable Object. Period: UTC month.
- **Stripe payment data**: Only the plan ID and Stripe event metadata (event type, timestamp) are stored in the `stripe_events` ledger table for duplicate and stale-event guards. No raw card data or full payment amounts are persisted.
- **Business data**: Sales orders, reports, and import records stored in Neon serverless Postgres. Each row carries `org_id` for row-level security; the `current_setting('app.tenant_id', true)` RLS policy forces tenant isolation per transaction.

**3. How we use your data**
- Usage counts are consumed at the start of every tool call to enforce per-company monthly limits (Free: 50 units, Pro: 2500 units, Team: 12000 units). When the limit is reached, the call is refused with a recoverable message.
- Stripe events are deduped via a `stripe_events` ledger; the `last_stripe_event_at` timestamp prevents processing of stale webhook payloads older than 300 seconds.
- Row-level security in Neon (`USING (org_id = current_setting('app.tenant_id', true))`) ensures one company's data is never visible to another, even through shared tables.

**4. Data retention**
- **Usage metrics**: Reset each UTC month; no long-term storage beyond the current period unless the company upgrades.
- **Stripe event ledger**: Retained indefinitely for auditability, but only `event_type`, `stripe_event_id`, and `last_stripe_event_at` are stored; no payload body.
- **Business data**: Retained per the customer's subscription tier; exportable on request.
- **Auth identity**: Retained for the duration of the MCP session; revoked on sign-out.

**5. User rights**
- **Access**: Users can view their current plan, usage, and billed amounts via the `get_my_plan` and `get_my_usage` tools.
- **Export**: On request, the company admin can export all business records associated with their `org_id`.
- **Deletion**: Account and associated data can be requested for deletion; Neon RLS ensures orphaned data is isolated.

**6. Security**
- Stripe secrets (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) and Better Auth secrets (`BETTER_AUTH_SECRET`) are stored as Cloudflare Workers secret bindings; never committed to source.
- Database connections use Hyperdrive with query caching off; connection strings are kept in `.dev.vars` (gitignored) and never in code.
- MCP tool inputs are validated with Zod 4 schemas before any database or Stripe API call.

**7. Changes to this policy**
Material changes will be communicated via the MCP server's `/mcp` metadata or email to the organization's registered contact.

---

## Terms of Service Draft

**Stockroom MCP Server — Terms of Service**

*Last updated: 2026-12-24*

**1. Acceptance**
By connecting to the MCP server as a verified organization member, you agree to these terms. The server is provided by the FDE (Forward Deployed Engineer) for Stockroom, a startup serving AI-native back-office software to small distributors and retailers.

**2. Services**
The MCP server provides tools for: catalog management, sales reporting, bulk import, and usage monitoring. Each organization (company) is entitled to a monthly usage allowance based on their plan: Free (50 units), Pro (2500 units), Team (12000 units). Unit weights: ordinary call=1, AI search=2, report run=25, import=1+1/1000 rows.

**3. Plan and usage**
- Plans are assigned per organization by an admin or owner via the MCP tool `upgrade_plan`.
- Monthly usage is counted per UTC period; when the allowance is exhausted, further tool calls are refused with a `PLAN_LIMIT_REACHED` message and a plain-text upgrade link (or an informational plans page in ChatGPT listing mode).
- Plan changes take effect after Stripe confirms the payment; no retroactive charges apply.

**4. Stripe payments**
- Subscriptions are created via Stripe Checkout sessions (subscription mode). No card data is stored on the server; Stripe handles all payment data per PCI DSS.
- The `/stripe/webhook` endpoint verifies the Stripe signature and updates the company's plan in Neon. Webhook events are idempotent via a `stripe_events` ledger.
- Plans are non-refundable within the billing period unless a cancellation is requested via the `/billing/cancel` flow.

**5. User conduct**
- Do not attempt to bypass usage limits, row-level security, or authentication.
- Do not submit malformed or malicious tool inputs; all inputs are validated with Zod 4.
- Do not reverse-engineer or scrape the MCP server's internal bindings or KV namespaces.

**6. Termination**
The FDE may terminate or suspend access to the MCP server for violation of these terms, repeated plan-limit evasion, or abuse of the webhook/rate-limit systems. Termination does not affect data ownership—export is available on request.

**7. Liability**
The FDE provides the MCP server "as is" without warranty of any kind. Liability for any claim, damage, or other issue is limited to the amount the organization paid for the associated Stripe plan in the current billing period.

**8. Governing law**
These terms are governed by the laws of the jurisdiction where the FDE operates; disputes shall be resolved in the appropriate courts.

---

## Test Account Plan for Reviewers

| Field | Value |
|-------|-------|
| **Organization ID** | `reviewer-test-org` |
| **Plan tier** | **Pro** (2500 monthly units, $29/month Stripe price) |
| **Usage limit** | 2500 units per UTC month |
| **Current usage** | 0 units (fresh test account) |
| **Login method** | Better Auth email sign-in; organization selected from verified token |
| **Stripe config** | `STRIPE_PRICE_PRO` = `price_1UpvY5QGGWu7Hwad87fww99V` (test mode) |
| **Webhook URL** | `https://learn-mcp-step-20.bashartc14.workers.dev/stripe/webhook` |
| **Test tools to verify** | `get_my_plan`, `get_my_usage`, ordinary tool call (counts 1 unit), `upgrade_plan` (owner/admin only, URL elicitation) |
| **Expected behavior** | - Free org: 50-unit limit, usage consumed; `PLAN_LIMIT_REACHED` when exceeded<br>- Pro org: 2500-unit limit, same enforcement<br>- Upgrade from Free→Pro creates Stripe Checkout session; plan updates in Neon after Stripe confirmation<br>- `upgrade_plan` non-admin receives `UNAUTHORIZED` error |
| **Contact for test access** | Reviewer should ask the FDE to set `org_id = reviewer-test-org` in `company_plans` table and confirm `STRIPE_PRICE_PRO` is configured |

---

## Reviewer Checklist (Summary)

The reviewer will verify the following before approving the directory listing:

- [ ] **MCP v2 compliance**: Server uses `createMcpHandler`; all tools have Zod 4 input/output schemas; annotations (`readOnlyHint`, `destructiveHint`, etc.) are set.
- [ ] **Auth flow**: Better Auth with D1 sign-in; organization + role resolved per request; `app.tenant_id` set per transaction.
- [ ] **Row-level security**: Neon policies (`USING (org_id = current_setting('app.tenant_id', true))`) on all business tables; narrow `SECURITY DEFINER` lookups revoked from PUBLIC.
- [ ] **Usage limits**: `USAGE_LIMIT_ENABLED` binding enforced; `OrgBilling` DO counts units per `org:<orgId>`; `PLAN_LIMIT_REACHED` message returned when limit exceeded.
- [ ] **Stripe integration**: Products (`Stockroom Pro`/`Stockroom Team`), monthly prices, Checkout sessions created server-side; webhook verifies signature; events deduped via `stripe_events` ledger.
- [ ] **Tool annotations**: Every tool has `readOnlyHint`/`destructiveHint` as appropriate; `get_my_plan` readOnly, `upgrade_plan` destructive.
- [ ] **Widget layout**: React widgets bundled into `ui://` resources; `WIDGET_URIS["plan"]` shows plan+usage; other widgets from step-19 preserved.
- [ ] **Theming**: Dark and light mode support via CSS variables; no hard-coded colors.
- [ ] **3–5 PNG screenshots** ≥ 1000px wide, cropped to app response only (no prompt text, no Claude/ChatGPT UI chrome).
- [ ] **Privacy policy** and **terms of service** hosted or inline; cover data collection, retention, user rights, Stripe payments, security.
- [ ] **Test account** with plan tier, usage limits, and login method as described above.
- [ ] **`LISTING_MODE`** env binding configured (`standard` for Claude directory; `chatgpt` for OpenAI plugin if submitted in parallel).

---

## Screenshot Requirements (3–5 PNGs, ≥ 1000px wide)

| # | Description | What to capture | File naming |
|---|-------------|----------------|-------------|
| 1 | **Tool response: `get_my_plan`** | The text response showing plan name (Pro/Team/Free), monthly units, and usage (e.g., "2500 units monthly, 42 used this period") | `01-get-my-plan.png` |
| 2 | **Tool response: ordinary call** | A tool call that consumes units (e.g., "ordinary" call returning "ran successfully" with a usage counter or plan status) | `02-ordinary-call.png` |
| 3 | **Tool response: `PLAN_LIMIT_REACHED`** | The error message when monthly limit is hit (e.g., "PLAN_LIMIT_REACHED: Pro includes 2500 usage units per month...") | `03-limit-reached.png` |
| 4 | **Widget: plan** | The `WIDGET_URIS["plan"]` rendering showing plan tier, usage, and remaining units | `04-plan-widget.png` |
| 5 | **Webhook/Checkout flow** (optional) | The `/billing/success` static page or a Checkout session URL (screenshot the confirmation, not the Stripe iframe) | `05-checkout-success.png` |

**Technical requirements:**
- PNG format, **minimum 1000px wide** (height proportional; no stretched images)
- **Crop to the application response only** — no prompt text, no Claude/ChatGPT sidebar, no chrome
- **No UI framework chrome**: hide any Claude Desktop/ChatGPT plugin wrapper; frame just the MCP server's JSON/text response or widget
- **File size**: ≤ 2MB each; sRGB color space; baseline PNG (not progressive)
- **Naming**: As listed above; place in the repo root or `assets/` folder; reference in `DISTRIBUTION.md` as shown

---

## Deployment Readiness

| Item | Command (run in own terminal, values from `.dev.vars`) |
|------|-------------------------------------------------------|
| Stripe secret key | `cf workers secrets update STRIPE_SECRET_KEY --text <value> --type secret_text` |
| Stripe webhook secret | `cf workers secrets update STRIPE_WEBHOOK_SECRET --text <value> --type secret_text` |
| Stripe Pro price ID | `cf workers secrets update STRIPE_PRICE_PRO --text price_1UpvY5QGGWu7Hwad87fww99V` |
| Stripe Team price ID | `cf workers secrets update STRIPE_PRICE_TEAM --text price_1UpvY7QGGWu7Hwad7siIMisj` |
| Verify deployment | `npm run dev` (local) or `cf deploy` (production) then test `/mcp` endpoint |

---

## References

- Claude Connectors Directory checklist: `.claude/skills/build-mcp-app/references/directory-checklist.md`
- OpenAI plugin guidelines: <https://platform.openai.com/docs/plugins/guidelines>
- MCP specification: <https://modelcontextprotocol.io/docs/2026-07-28/getting-started/intro>
- Better Auth docs: <https://better-auth.com/docs>
- Neon RLS reference: <https://neon.com/docs/postgres/row-level-security>
- Cloudflare Workers KV: <https://developers.cloudflare.com/kv>
- Cloudflare CLI secrets: <https://developers.cloudflare.com/workers/cli/reference/#cf-workers-secrets-update>