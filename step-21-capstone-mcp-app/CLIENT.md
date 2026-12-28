# Client brief — Stockroom Inventory

## Problem

Small distributors and retailers often track stock, suppliers, and replenishment across spreadsheets and disconnected systems. Staff need a fast way to answer stock questions and prepare purchase orders without exposing one company's data to another.

## Proposed product

A multi-company inventory assistant connected through MCP. It will support product lookup, stock-on-hand and reorder visibility, supplier records, and purchase-order preparation. Managers control purchasing actions; staff receive role-appropriate access.

## Proposed delivery scope

- Company-aware authentication and membership.
- Products, suppliers, stock movement ledger, and purchase orders.
- MCP tools plus intent-selected inventory screens.
- Tenant isolation, tests, operational logs, and deployment documentation.

## Commercial assumptions

Pricing and infrastructure costs are not yet validated. Do not quote a final monthly fee until pilot users, transaction volume, database size, support needs, and hosting usage are measured.

## Five acceptance tests

1. A manager from Company A can create a product and see it in Company A's inventory.
2. A staff member from Company A can read permitted inventory but cannot perform manager-only purchasing actions.
3. A user from Company B cannot read or mutate any Company A record, even when guessing record UUIDs.
4. A stock receipt increases derived on-hand quantity and is traceable to a movement.
5. A draft purchase order references only suppliers and products belonging to the active company.

## Status

This is a working proposal and acceptance-test plan. The application is not yet ready for client use or live data.
