# CLIENT.md — Stockroom, for a small distributor

The "client" for this pass is the student themselves, role-playing the owner of a small
distributor business — the same kind of client Stockroom is built for (see `AGENTS.md`'s client
framing). Interview, proposal, demo and acceptance tests below are real answers, not invented.

## Discovery notes (short interview)

**How do you track stock today?**
Mostly spreadsheets, with some of it still done on paper.

**What's the single biggest pain point with that?**
Manually matching figures and verifying everything by hand — checking that what the spreadsheet
says and what's physically on the shelf actually agree, order by order.

**Roughly how many SKUs and purchase orders a month?**
About 50 purchase orders a month. (Exact SKU count wasn't counted precisely during the interview —
a real discovery call would pin this down before scoping, since it affects whether the free tier's
100-call/month limit is realistic for this client.)

**What would make you say "yes, I'd pay for this"?**
If it genuinely makes the work easier and automates what's currently manual — specifically the
matching/verification step, not just moving the same spreadsheet into a chat window.

## Proposal

**Scope (in):**
- Ask in plain language for stock levels, supplier terms, and purchase order status — no more
  manually cross-checking spreadsheet rows against paper counts.
- Place and track purchase orders from chat (Claude or ChatGPT), with a running dashboard of
  what's low, what's pending, and what the stockroom is worth.
- One sign-in per staff member, roles enforced (not everyone should be able to remove a teammate
  or change company settings).
- Search supplier terms and return policies by meaning, with a cited answer — not a document
  to re-read every time.

**Scope (out, for this pass):**
- Product-description semantic search ("do we carry anything like X") — the underlying feature
  exists but isn't populated for a real company's own catalog yet (see NOTES.md's honest gaps).
  This is a known gap, not a hidden one.
- Connecting to a real identity provider for single sign-on — registered and ready, but not
  configured against this client's actual IdP, since they don't have one yet.
- A live stock-count import from a real warehouse scanner — the CSV import path exists and is
  tested, but no real device integration was built.

**Price:** $29/month (Pro tier, 2,000 tool calls/month), scaling to $99/month (Team, 10,000 calls)
once purchase-order volume grows past what Pro comfortably covers. At ~50 purchase orders/month
plus routine stock checks, this client fits comfortably inside the Pro tier's limit. Reasoning in
NOTES.md's "Suggested price" section: infrastructure cost per customer at this scale is close to
zero, so the price reflects the product (the right screen appearing when asked), not raw compute.

## Demo notes

Demo video (2:37): https://youtu.be/6_nD7FbAdeM

Walked through the five-step demo script in NOTES.md against the live deployed server
(`https://learn-mcp-step-21.maryamfaizan-mcp.workers.dev`), in both Claude and ChatGPT:
show low-stock products, place an order, check a supplier's return policy, see the stockroom
dashboard, and upgrade the plan through Stripe Checkout. All five ran as designed — see the
manual-pass table and the full 25-prompt eval run in `NOTES.md`/`evals/results.md` for the detailed
results, including two tools (`approve_purchase_order`, `add_supplier_term_document`) that got
their first real end-to-end test during this pass: approving a purchase order correctly moved
stock on hand, and adding a real supplier-terms document made it immediately searchable.

**Feedback (as the client):** the chat-first flow genuinely removes the "which screen do I even
open for this" friction a spreadsheet has — asking for "products running low" or "our supplier's
return policy" and getting a direct answer, instead of hunting through tabs, is the actual value.
The plan-upgrade flow (a real Stripe Checkout, never asking for a card number in the chat) felt
trustworthy enough to actually pay through.

## Acceptance tests

| # | Test (in the client's words) | Result |
| --- | --- | --- |
| 1 | "Show me what's running low so I know what to reorder." | PASS — table of low-stock products appeared correctly |
| 2 | "Let me order more from a supplier without digging through a spreadsheet." | PASS — order placed and confirmed with the right total |
| 3 | "Tell me what a supplier's return policy actually says, without me re-reading the PDF." | PASS — cited answer, correct policy line |
| 4 | "Give me the big picture — how's the stockroom doing overall?" | PASS — dashboard with SKU count, low-stock count, pending orders, stock value |
| 5 | "Let me upgrade our plan without having to call anyone or email a form." | PASS — real Stripe Checkout, confirmed plan change afterward |

**5 of 5 passed.**
