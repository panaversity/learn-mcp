# Stockroom Inventory — client handover

> This file is the client-facing half of the capstone. The discovery notes and
> the demo feedback must come from a real conversation (a small business, or a
> classmate playing one). The sections marked **to fill** are the parts only that
> conversation can supply; everything else is written and can be sent as is.

## 1. Discovery notes (30-minute interview)

**Who I spoke to:** _to fill — name, role, business, size._
**How they track stock today:** _to fill — spreadsheet, notebook, the till, an
accounting package?_

Questions asked, and what to listen for:

1. Walk me through yesterday: how did you know what to reorder?
2. What happens when something runs out that a customer wanted?
3. Who is allowed to spend money on stock, and who checks it?
4. How do you decide how much to order — a number, a feeling, a supplier minimum?
5. What do you do when a delivery is short or damaged?
6. Which supplier terms matter most (lead time, minimum order, payment days)?
7. What would you never let an AI do on its own?

Notes: _to fill._

## 2. Proposal (one page)

**Problem.** Stock is counted in a spreadsheet that is a day old, reordering
depends on one person's memory, and nobody can say what the stockroom is worth
without opening three files.

**What we will build.** Stockroom Inventory, connected to the AI app the team
already uses. Staff ask in plain language; the app shows the stock list, the
reorder form, a purchase order, or a dashboard. Every number comes from a ledger
of stock movements, every write is recorded with who did it, and a manager
approves spending.

**In scope (pilot, four weeks).** Products, suppliers and reorder rules; stock
ledger and adjustments; reorder suggestions; purchase orders with approval and
delivery; four screens; two roles; one company per deployment account.

**Out of scope.** Barcode scanning, accounting integration, partial deliveries,
multi-warehouse transfers, supplier portals, importing a price-list PDF (all
quoted separately).

**How you will judge it.** Section 5: five acceptance tests in your words.

## 3. Price

**$249 per company per month**, billed annually, plus **$1,500 onboarding**
(catalogue, suppliers, roles, reorder rules, and the first week of hand-holding).

Included: the screens, the reorder procedure, the approval trail, and support
during business hours. Not included: accounting integration, custom reports, or
hardware.

The reasoning is in `NOTES.md` section 8: hosting for three companies is about
$26 a month; the price is for the product and the support, not the servers.

## 4. Live demo (notes to fill after the session)

Script (three minutes):

1. "What's running low?" → the low-stock dashboard. Point at the out-of-stock
   count and the suggested quantities.
2. "Show me the stock list" → the stock table, with each product's reorder point.
3. "Order what's low from Northwind" → the reorder form, change one quantity,
   save → the purchase-order card.
4. "Approve it" as a manager → the card moves to approved; as a member, the
   server refuses.
5. "The delivery arrived" → mark received, then reopen the stock table and show
   the counts moved.

Feedback heard: _to fill._
Changes agreed as a result: _to fill._

## 5. Acceptance tests (in the client's words)

| # | The client's test | Result |
| --- | --- | --- |
| 1 | "I ask what is low and I get a list I could act on, with amounts." | _to fill_ |
| 2 | "I can order from my usual supplier without typing SKUs." | _to fill_ |
| 3 | "Only a manager can approve spending, and I can see who approved what." | _to fill_ |
| 4 | "When a delivery arrives, the counts change and I can see why." | _to fill_ |
| 5 | "I cannot see another company's stock, even by asking directly." | _to fill_ |

Each test is marked **passed** or **failed** after the client tries it. A failed
test is a defect, not a negotiation.
