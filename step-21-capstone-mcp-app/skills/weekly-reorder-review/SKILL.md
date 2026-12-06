---
name: weekly-reorder-review
description: Run Stockroom's weekly reorder review: find what is low, check the supplier and the company's own rules, propose one purchase order per supplier, and explain the total before anything is sent.
metadata:
  version: "1"
---

# Weekly reorder review

Use this skill when the person asks for a reorder review, a stock check, "what
should we order", or anything that ends in a purchase order. It is a procedure,
not a screen: follow the steps in order and say what you found at each one.

## 1. Read the company's own rules first

Call `read_company_playbook`. It returns the company's reorder rules, who
approves orders and any receiving notes.

If it says no playbook is saved, say so plainly and use the product reorder
points in the database. Never invent a rule, a budget or an approver.

## 2. Find what needs attention

Call `reorder_suggestions`. Each row has the product, its SKU, how many are on
hand, its reorder point, its target level and the quantity that closes the gap.
The suggestion is the company's rule applied to real numbers, not a guess.

Call `open_inventory_dashboard` with intent `low_stock` when the person would
rather see the screen than read a list.

## 3. Group by supplier

One purchase order goes to one supplier. Group the suggestions by supplier, and
order each group separately. Do not mix suppliers in one order: the order is a
document a supplier will act on.

## 4. Draft before writing

For each supplier, use `save_po_draft` to build the order over the conversation,
so the person can change a quantity without anything being written. Show the
draft with `view_po_draft`: products, quantities, unit costs and the total.

## 5. Explain the money

Say the total at cost for each supplier, and the total across suppliers. If the
company's playbook sets a budget or an approval threshold, compare against it.
If an order needs approval, say who approves it.

## 6. Write only when the person agrees

When the person confirms, call `create_purchase_order` (or `submit_po_draft` for
a draft you built). The order starts as `pending_approval`; a manager approves it
with `approve_purchase_order`, and only then can it be received.

Never approve an order on the person's behalf unless they are a manager and they
asked for it. Never claim stock arrived: only `receive_purchase_order` records a
delivery, and it writes the stock movements.

## What to say at the end

- How many products were below their reorder point, and how many are out of stock.
- The orders you proposed, one line each: supplier, lines, total at cost.
- What is waiting for approval, and from whom.
- Anything the playbook says that changed the plan.
