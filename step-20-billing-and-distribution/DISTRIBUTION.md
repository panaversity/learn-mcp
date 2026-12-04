# Distribution: getting Stockroom's connector listed

This is the packet a directory reviewer asks for: what the server is, what it
costs, how to try it without paying, what data it touches, and the screenshots
that show the screens working. It is written for **Claude's Connectors
Directory** first and **ChatGPT's plugin directory** second, because both review
the same things.

The step does not require you to submit. It requires this packet, complete enough
that a submission would not be rejected for a missing piece.

---

## 1. What is being submitted

| Field | Value |
| --- | --- |
| Name | **Stockroom Sales Assistant** |
| What it does | Answers sales questions, opens an intent-driven dashboard, imports orders in bulk, runs a year-end report that waits for an admin's approval, and shows the company's plan and usage. |
| Server URL | `https://learn-mcp-step-20.taha12ok-mcp.workers.dev/mcp` |
| Auth | OAuth 2.1 through this server's own Better Auth provider (CIMD-first, DCR accepted), with company (tenant) membership from the organization plugin. No static bearer token. |
| Transport | Streamable HTTP, stateless handler |
| Hosting | Cloudflare Workers (own account), Neon Postgres through Hyperdrive, D1 for auth data |
| Pricing | Free (100 calls/month), Pro $29/month, Team $99/month — paid through Stripe in test mode for this step |
| Support | an address on the seller's own domain (a placeholder below) |
| Privacy policy URL | a page on the seller's own domain (draft below) |
| Terms URL | a page on the seller's own domain (draft below) |

## 2. Claude directory checklist

From `.claude/skills/build-mcp-app/references/directory-checklist.md`, checked
against this step's code. "In client" means it can only be confirmed by looking at
the rendered connector, so it is on the screenshot list rather than ticked here.

| Area | Requirement | Status in this server |
| --- | --- | --- |
| Auth | OAuth (DCR or CIMD) or none | **Done.** Better Auth OAuth provider + MCP plugin; tokens checked for issuer, audience and expiry before any tool runs. |
| Tool annotations | `title` on every tool, plus read/destructive/idempotent hints | **Done.** Every `registerTool` sets `title` and `annotations`; the billing gate is not a tool, so it cannot be forgotten by a new one. |
| Tool names | ≤ 64 chars, snake/kebab case | **Done.** All names are `snake_case` and short (longest: `update_company_playbook`, 23). |
| Widget layout | Inline height ≤ 500px, no nested scroll, 44pt targets, AA contrast both themes | **Partly done.** The cards are compact and there is one scroll container (the table). Contrast: the widgets use host CSS variables, so it follows the host theme; confirm in client. |
| Theming | Transparent background, `color-scheme: light dark`, host tokens | **Done.** Every page has `<meta name="color-scheme" content="light dark">` and a transparent background built by `scripts/build-widgets.mjs`; `useWidget` copies the host theme to `data-theme`. |
| External links | `app.openLink`, origins declared | **To do at submission.** The Stripe Checkout link is returned as a URL in a tool result and opened by the host (URL-mode elicitation), not clicked inside the iframe. Declare `https://checkout.stripe.com` in *Allowed link URIs*. |
| Helper tools | Widget-only tools marked `_meta.ui.visibility: ["app"]` | **Not needed.** No tool is widget-only; every tool is callable from the chat, and the widgets only render results. |
| Screenshots | 3–5 PNGs, ≥ 1000px wide, cropped to the response | **To do.** See section 6. |

## 3. ChatGPT plugin directory checklist

| Requirement | Status |
| --- | --- |
| A remote MCP server with OAuth | **Done** — same `/mcp` endpoint, same Better Auth sign-in. |
| No client-specific APIs | **Done.** Widgets use only `@modelcontextprotocol/ext-apps`; a host without MCP Apps still gets the tool's text. |
| Clear tool descriptions written for a model | **Done.** Each description says when to use the tool and what it will not do. |
| A test account or test path for reviewers | **Section 5.** The Free plan needs no payment; the upgrade path runs in Stripe test mode. |
| Privacy policy and terms | **Section 4**, to be hosted on the seller's domain. |
| Logo and short/long description | **To do** — seller's brand assets, not code. |
| Contact and support process | **To do** — the seller's support address. |

## 4. Privacy policy and terms (draft)

These are drafts to adapt and host; they are not legal advice.

### Privacy policy (draft)

> **Stockroom Sales Assistant — privacy policy**
>
> We run a remote MCP server that answers questions about the sales data of the
> company you sign in for. This policy says what we store and why.
>
> **What we collect.** Your name, email address and user id from the sign-in
> provider; the company (organization) you belong to and your role in it; the
> sales records that company uploads or seeds (customers, products, orders,
> imports, reports, company settings); a monthly count of tool calls per company;
> and billing identifiers from Stripe (customer id, subscription id, plan). We do
> not receive or store card numbers: payment happens on Stripe's pages.
>
> **Where it is stored.** In Cloudflare (Workers, D1 for sign-in data, Durable
> Objects for drafts, counters and usage) and in Neon Postgres (business data and
> plans), in the regions those providers choose for the account.
>
> **How it is separated.** Every business row carries the company id and is
> protected by row-level security, set per transaction from the signed-in user's
> verified company. Usage is counted per company. One company's data is not
> visible to another.
>
> **Who we share it with.** Stripe (payments), Cloudflare and Neon (hosting), and
> nobody else, except where the law requires it. We never sell data. We do not use
> your sales data to train models.
>
> **How long we keep it.** Business data until the company deletes it or closes
> its account; sign-in data while the account exists; billing events as long as
> tax and accounting rules require; usage counts for the current and previous
> month.
>
> **Your choices.** Ask an admin of your company to remove you; ask us to export or
> delete the company's data at the address below. Deleting the company removes its
> business rows.
>
> **Contact.** privacy@example.com (replace with the seller's address).

### Terms of service (draft)

> **Stockroom Sales Assistant — terms**
>
> The service is provided to businesses. You must be authorised to connect the
> company you sign in for. Plans are billed monthly through Stripe; the Free plan
> has a monthly call allowance and does not include bulk imports or year-end
> reports. Paid plans renew until cancelled; cancelling stops the work that needs
> the paid features at its next run-time check, and existing data stays. We may
> change limits with notice. The service is provided "as is"; our liability is
> limited to the fees paid in the previous three months. Do not use the service to
> break the law or to attempt to reach another company's data.

## 5. Test account plan for reviewers

Reviewers must be able to reach every screen without a real payment.

1. **Sign in.** Open the connector URL and sign in with any account; signing in
   creates a company and makes you its owner. That company starts on **Free**.
2. **Seed data.** Ask: *"Seed my company with the demo sales data"*
   (`seed_my_company_data`). The sample year is copied into the reviewer's own
   company, so every question has an answer.
3. **See the plan screen.** Ask: *"What plan am I on and how much have I used?"*
   (`get_my_plan`) — the plan, the allowance and the plans table.
4. **See a limit.** The Free plan has 100 calls a month and no bulk imports or
   year-end reports. Ask for an import or a report to see a refusal that says why,
   or call the server 100 times to exhaust the allowance (a script can do this).
5. **See the upgrade path (test mode).** Ask: *"Upgrade me to Pro"*. The server
   returns a Stripe **test-mode** Checkout link; pay with card `4242 4242 4242
   4242`, any future expiry and any CVC. When the webhook lands, `get_my_plan`
   shows Pro and the new allowance.
6. **Nothing to clean up.** The reviewer's company is their own; no demo company is
   modified.

If a reviewer should not touch Stripe at all, steps 1–4 already cover the tool
surface, the plan check and the plan screen.

## 6. Screenshots

Claude asks for 3–5 PNGs, at least 1000px wide, cropped to the app response (no
prompt text in frame). For this step, capture:

| # | Shot | Why |
| --- | --- | --- |
| 1 | `get_my_plan` on Free, showing 3 KPI cards and the plans table | The plan screen and the allowance |
| 2 | A refusal from the plan check (import or allowance) | The check is real and the message is recoverable |
| 3 | `get_my_plan` after a test-mode upgrade, now Pro | The webhook, not the tool, changed the plan |
| 4 | The dashboard (`open_dashboard`, from step 19) | The screen reviewers spend the most time in |
| 5 | The order form, filled, before Save | The interactive widget |

Two of these are required by this step's submission checklist, saved in this
folder: `claude.png` and `chatgpt.png` — each must show **a limit being reached**
and **`get_my_plan` after a test-mode upgrade**, in Claude and in ChatGPT.

## 7. What is still missing before a real submission

- The seller's own domain for the server, privacy policy and terms (this step
  deploys on `workers.dev`).
- A support address, and a stated response time.
- Logo and short/long description copy for both directories.
- Stripe **live** keys and live prices (this step is test mode only, by design),
  plus tax handling if the seller must collect it.
- A data-deletion procedure with a named owner, and an export path for a company
  that leaves.
- The two required screenshots plus the three extra ones above, at ≥ 1000px.
- A final in-client pass in Claude Desktop, claude.ai and ChatGPT, checking widget
  height, contrast in dark mode, and that every link opens outside the iframe.
