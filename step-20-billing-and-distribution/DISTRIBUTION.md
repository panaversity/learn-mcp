# DISTRIBUTION.md — Step 20: Directory listing & billing

Prepare this server for listing in **Claude's Connectors Directory** and **ChatGPT's plugin directory**. This is a
DRAFT pack. **Nothing here claims a listing was submitted or approved, and no screenshots have been taken.**
Step 20's bootcamp README is intentionally untouched.

---

## 1. What's true about this server (honest baseline)

- Remote **MCP server** on Cloudflare Workers; **Streamable HTTP at `/mcp`**; MCP protocol revision **2026-07-28**.
- **Auth**: Better Auth (OAuth authorization-code + refresh), **CIMD** preferred; companies (organizations) +
  roles via Better Auth `organization`; tenant = verified token `org_id`; membership + role re-checked on **every**
  request; **no tool accepts org_id/user_id**; per-tenant **RLS (FORCE)** + `app.tenant_id` per transaction; D1 auth
  only; Neon business data via Hyperdrive, query caching off; connector role **NOBYPASSRLS**, no TRUNCATE.
- **Billing (Step 20)**: 3 plans **free/pro/team**, per-plan **monthly limits in Neon**; **plan check on every tool
  call**; usage metered per company in **Durable Object `org:<orgId>`**; recoverable message + upgrade link; **Stripe
  TEST MODE** checkout (owner/admin, server-side); **verified webhook** applies plan once; cancellation supported;
  sealed `requestState`; costly-action confirmation; `get_my_plan` + `ui://my-plan` widget.
- Tool annotations (`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`) are set on every tool.
- **MCP Apps** widgets are self-contained `ui://` resources; no external CDN; no `window.openai`; standard APIs only.

---

## 2. Connector-directory checklist (completed honestly)

Status legend: ✅ done in code · 🟡 partially done / operator must verify · ⬜ not done (see §6).

### Auth
- ✅ OAuth (authorization code + refresh) **or** company admin provides tokens; **not** static-bearer-only. (Static
  bearer is possible via the server but **blocks public listing**; use OAuth for a directory build.)
- ✅ CIMD preferred; DCR available via Better Auth. (No listing claim made.)
- 🟡 **`auth` type** (`oauth` vs `none`) must be chosen per listed build; **this server requires auth** → `oauth`.
  Operator confirms in the directory UI.
- ⬜ A **dedicated test account** with sample data for reviewers (see §4) — not yet created in this session.

### Tools
- ✅ Every tool has `annotations.title` + `readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`.
- ✅ snake_case names, ≤ 64 chars. No `org_id`/`user_id` inputs.
- ✅ Costly/irreversible actions ask for confirmation (step-16 pattern + sealed `requestState`); **payment is never a
  form**; URL-mode elicitation to Stripe Checkout + plain-link fallback.
- ✅ **No checkout in chat / no checkout in widget**; `get_my_plan` widget shows plan+usage only.
- ✅ Clear **recoverable** errors; no secret/PII in errors; bounded outputs (pagination).
- 🟡 Widget-only helper tools would carry `_meta.ui.visibility:["app"]`; currently none needed.

### Widgets (MCP Apps) — directory rules
- ✅ Inline height **≤ ~500px**; no nested scroll containers; **44pt** min touch targets; **WCAG-AA** contrast in
  light + dark. (Verify in real Claude/ChatGPT render.)
- ✅ `html, body { background: transparent }`; `<meta name="color-scheme" content="light dark">`; host CSS tokens
  via `applyHostStyleVariables`. (Our widgets use host theme; verify.)
- ✅ No raw-HTML injection of untrusted data (`esc()`); payload kept small; read-only.
- ✅ External links open **outside** (`app.openLink` / `target=_blank rel=noopener`); origins declared.
- 🟡 **`openWorldHint`/Allowed link URIs**: operator lists allowed link origins in directory; `upgrade` link target
  (`…/billing/upgrade`) must be an allowed origin.

### Screenshots (see §5 — NOT taken here)
- 3–5 PNGs, **≥1000px wide**, **cropped to the app response**, **no prompt text in frame**, **nothing private**,
  both light + dark where relevant. **No screenshots fabricated or committed in this session.**

### Other
- ✅ **Privacy policy** draft (§3.1) + **terms** draft (§3.2) — **operator must review with counsel + publish real URLs**.
- ✅ **Test account** plan (§4).
- ✅ **No secrets committed**; `.dev.vars.example` placeholders; keys = Wrangler secrets; production creds off build machine.
- ✅ **Test mode Stripe only** in this step; live keys not used; no real purchase claimed.
- ✅ `DISTRIBUTION.md`, `NOTES.md`.
- ⬜ Public listing submission itself; operator review; directory badge; live deployed URL; legal review; real screenshots.

---

## 3. Policy drafts (NOT legal advice; publish your own reviewed versions)

### 3.1 Privacy policy (draft)
**Scope.** "Stockroom sales assistant" MCP server (this product) for business customers ("Companies").
**Data we process.** Account/identity data via Better Auth (email, name, org membership/role); OAuth tokens (hashed);
your business data you submit to tools (customers, orders, products, policy documents); usage metering counts
(per company per month); billing metadata (plan, Stripe customer/subscription ids, checkout session ids, event ids);
operational logs. **We do not sell data. We do not train models on your data.**
**Where data lives.** Cloudflare Workers (+D1 for auth, Durable Objects for per-company usage, KV for settings);
Neon Postgres (your business data + billing, **isolated per company with row-level security**); Stripe (test mode here;
in production, Stripe holds card data — **we never receive or store card numbers**; no card data passes through chat
or widgets); AI client (Claude/ChatGPT) receives only what a tool returns.
**Sharing.** Processors: Cloudflare, Neon, Stripe, your AI client. No third-party advertising.
**Retention.** You can delete your data; cancellation stops billing + queued work; usage counts roll off monthly.
**Your rights.** Access, correction, deletion, export; contact `<privacy@example.com>`.
**Security.** TLS; per-company isolation; least privilege; secrets in a secret manager; signature-verified webhooks.
**Contact / DPA.** `<...>`. (Draft — have counsel finalize.)

### 3.2 Terms of service (draft)
**Eligibility.** Business use; you must have authority for your Company; you're responsible for your AI client + data.
**Accounts.** Keep credentials secret; owners/admins control membership + billing; one Company's data is never shared
with another. **Acceptable use.** No unlawful use; no reverse-engineering; no circumventing limits/rate limits; no
injecting instructions to bypass controls.
**Plans & billing.** free/pro/team; per-plan **monthly usage limits enforced on the server**; Stripe test mode in
this step (production would bill per plan; **plan changes only on verified Stripe webhook**; owner/admin only;
checkout on Stripe's pages; cancellation stops paid features + queued work at next run-time check; **no refunds
guaranteed** here); reset monthly. **No checkout/promotion inside chat for a listed ChatGPT plugin** (§5.1).
**AI outputs.** Tool outputs are **not professional advice**; verify before acting; no warranty of accuracy.
**Warranty/Liability.** Provided "as is" in this draft; liability caps `<...>`; (finalize with counsel).
**Termination.** You can stop; we can suspend for abuse; data handling per privacy policy.
**Governing law.** `<...>`. (Draft — have counsel finalize.)

---

## 4. Test account plan for reviewers (no secrets committed)

- Create a **dedicated, non-production** company + reviewer account(s) in a **test-mode** deployment; **never** share
  real customer data; seed **synthetic** orders/products/customers + one policy document; **no production keys**.
- Reviewer credentials + URLs delivered **out-of-band** by the operator at submission time; **nothing committed** to
  this repo; rotate after review.
- **Roles to test**: `owner`, `admin`, `member`. Non-owner/admin upgrade refusal; per-company isolation (two test
  companies); usage-limit hit + recoverable message + upgrade link; `get_my_plan`; (test-mode) upgrade via Stripe
  test card `4242 4242 4242 4242` (any future date, any CVC) **only against test-mode Stripe**; webhook verified;
  cancellation.
- **No real Stripe keys in test account.** Stripe **test mode** only.

---

## 5. Screenshots list (NOT taken in this session; requirements for submission)

3–5 PNGs ≥1000px wide, cropped to app response, no prompt text, no private data, committed in the step folder as
`claude.png`, `chatgpt.png`, plus extras. **Not fabricated.** Capture in real clients:

1. `claude.png` — `get_my_plan` widget + usage (Claude).
2. `chatgpt.png` — `get_my_plan` widget + usage (ChatGPT), **chatgpt listing mode** (no upgrade link).
3. **Limit reached** — recoverable `PLAN_LIMIT_REACHED` + upgrade link (Claude); chatgpt variant without link.
4. **Upgrade flow** — `input_required` URL-mode elicitation to Stripe Checkout **outside** chat + plain-link fallback
   (test mode; screenshot our prompt, NOT card fields; no real card data).
5. **Costly-action confirmation** — form-mode elicitation stating usage share.
6. Orders/sales widget (existing) + company settings for completeness.

---

## 6. What's still missing before actual submission

- **Legal**: reviewed **privacy policy + terms** with real entity, jurisdiction, contacts, DPA, retention, sub-processors,
  refund/cancellation terms, liability; publish at real URLs. (§3 are drafts; not legal advice.)
- **Deployment**: ✅ deployed on 2026-12-10 to the learner's Cloudflare account (`learn-mcp-step-20`, see `NOTES.md`): own D1, KV and Hyperdrive (`step-20` Neon branch) with `db/migrations/*.sql` applied, including `0011_billing.sql`; `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` set as Wrangler secrets. ⬜ Still missing: **Stripe test-mode** products/prices + webhook endpoint `/webhooks/stripe` and the `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` secrets (no Stripe keys on the build machine yet); (production would later move to live Stripe after test-mode review).
- **Stripe test-mode prices**: set `plans.stripe_price_id` in Neon for pro/team (test-mode `price_...`); **no keys
  committed**. **No real purchase was performed or claimed in this session.**
- **Screenshots**: real captures in Claude + ChatGPT (§5); nothing fabricated here.
- **Test account**: provisioned + seeded (§4); reviewer access out-of-band.
- **Widget polish**: verify inline height, touch targets, WCAG-AA light/dark in both clients; declare **Allowed link
  URIs**; confirm `app.openLink`.
- **Public listing submission** in Claude Connectors Directory + ChatGPT plugin directory; operator review; **no
  public listing was submitted**.
- **`/billing/upgrade`, `/billing/success`, `/billing/cancel` pages**: referenced URLs; the upgrade **link** opens
  outside chat; in this step `upgrade_plan` returns a real Stripe Checkout URL; a standalone human page is operator
  work (not required for the server logic).

---

## 7. ChatGPT-listing setting + rule (REQUIRED NOTE)

**A listed ChatGPT plugin may NOT show plans, promote upgrades, or link to checkout** (OpenAI plugin guidelines
**§5.1 Commerce & monetization**; also no in-app purchase / external purchase links for a listed plugin).

**Implemented setting `LISTING_MODE=chatgpt`** (Wrangler var; not per-tenant; not a secret):
- **KEEPS all per-company usage limits** (plan check on every call; monthly limits; usage metering unchanged).
- **DROPS the upgrade link** in `PLAN_LIMIT_REACHED` + `get_my_plan`.
- **Does NOT register `upgrade_plan`**; **no checkout link anywhere**; no plan promotion; no card forms.
- A non-listed / default deployment uses `LISTING_MODE=default` (or unset) for limits + upgrade link.

> Bottom line for a **ChatGPT listing**: enforce limits; do not show/promote plans; do not link checkout; upgrades
> must happen outside the listed plugin. Use `LISTING_MODE=chatgpt`. (Separate non-listed deployment can offer upgrade.)

---

## 8. References
- Claude: Connectors Directory submission + review criteria; "directory vs custom connector"; `app.openLink`.
- `.claude/skills/build-mcp-app/references/directory-checklist.md`.
- OpenAI: plugin guidelines (**Commerce & monetization §5.1**); upload & submit plugin.
- MCP 2026-07-28: elicitation (URL mode), multi-round-trip `requestState`, MCP Apps; `createRequestStateCodec` (step 16).
- Stripe: Checkout; subscriptions; **webhooks signature verification**; **test mode**.
