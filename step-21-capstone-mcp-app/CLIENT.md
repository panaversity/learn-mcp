# Step 21 Capstone — Client Discovery & Validation

**Project:** Multi-Tenant Inventory Management MCP Application  
**Developer:** Faqeha Noor  
**Program:** CCDV-F Bootcamp Part I — Learn MCP  
**Capstone:** Step 21

---

## 1. Executive Summary

The Step 21 Capstone is a multi-tenant Inventory Management application built using the Model Context Protocol (MCP).

The application enables users to access business inventory workflows through AI clients such as Claude and ChatGPT.

The primary engineering objective is to demonstrate how AI assistants can interact with business data through secure, authenticated, and tenant-scoped MCP tools.

## 2. Problem Statement

Businesses need reliable ways to access inventory information, monitor stock levels, retrieve supplier details, and track purchase orders.

Traditional workflows can require users to navigate multiple screens and manually locate information.

This project explores a natural-language interface for these workflows while maintaining company-level access restrictions.

## 3. Proposed Solution

Build an MCP-powered inventory application that provides:

- Inventory lookup and stock monitoring.
- Product and SKU information.
- Low-stock and reorder-level visibility.
- Supplier information retrieval.
- Purchase order tracking.
- Company membership and role-based permissions.
- Tenant-isolated access to business records.
- AI-client integration through MCP.

## 4. Implemented Features

| Feature | Implementation |
|---|---|
| Authentication | Better Auth |
| Company access | Membership and role checks |
| Inventory | Product and stock retrieval |
| Suppliers | Supplier records and contact details |
| Purchase orders | Order status and item details |
| Database | PostgreSQL with tenant isolation |
| MCP integration | Claude and ChatGPT |
| Deployment | Cloudflare Workers |

## 5. Demonstration Evidence

The following records were observed during actual application testing.

### Inventory Record

- Product: Alpha Paper Plates
- SKU: ALP-PLATES
- Available stock: 4
- Reorder level: 10
- Stock status: Low stock

### Supplier Record

- Supplier: Alpha Supply Co
- Email: orders@alpha.example
- Payment terms: Net 30
- Phone/address: Not returned

The email uses the reserved `.example` domain and is demonstration data.

### Purchase Order Record

- PO ID: f8e00175-7f46-476b-a821-286433150a77
- Supplier: Alpha Supply Co
- Date: December 10, 2026
- Status: Draft
- Product: Alpha Paper Plates
- SKU: ALP-PLATES
- Quantity: 10
- Unit cost: 1.50
- Total: 15.00
- Currency: Not specified

These results demonstrate working data retrieval. They do not constitute external client acceptance.

## 6. AI Client Integration

The application has been tested through Claude and ChatGPT MCP integrations.

The documented demonstration scenarios cover:

1. Retrieving inventory records.
2. Identifying products below their reorder levels.
3. Retrieving supplier information.
4. Listing purchase orders.
5. Displaying order details and totals.

Six screenshots have been captured as supporting client-integration evidence:

- claude.png
- claude1.png
- claude2.png
- chatgpt.png
- chatgpt1.png
- chatgpt2.png

## 7. Client Discovery

**Status: Pending genuine discovery evidence**

A verified external client or classmate discovery conversation has not yet been documented.

The following information must be collected through an actual conversation:

- Participant role and relationship to the project.
- Existing inventory-management challenges.
- Desired workflows and requirements.
- Feedback on the proposed application.
- Date and method of discussion.

No fictional conversation or client statement is included.

## 8. Proposed Validation Questions

The following questions can be used in a genuine discovery conversation:

1. How do you currently track products and available stock?
2. How do you identify products that need restocking?
3. How do you manage supplier contact information?
4. How do you track purchase orders and their statuses?
5. Would natural-language access to these workflows be useful?
6. What security and access-control requirements would you expect?

Responses should be recorded accurately after the conversation.

## 9. Commercial Proposal

**Status: Pending client discussion**

No commercial agreement or confirmed pricing has been established.

Potential commercial considerations include:

- Number of companies supported.
- Number of users per company.
- Inventory-management requirements.
- Integration and support requirements.
- Hosting and operational costs.

A final proposal should be prepared only after understanding actual client needs.

## 10. Client Feedback & Acceptance

**Status: Pending**

No formal client acceptance or external testimonial has been recorded.

Technical demonstrations and successful application tests are not represented as client approval.

This section will be updated when genuine feedback and acceptance evidence are available.

## 11. Evaluation & Next Steps

The remaining validation activities are:

- Complete the required intent-based evaluation scenarios.
- Record actual MCP tool selections in Claude and ChatGPT.
- Document successful and unsuccessful responses.
- Conduct a genuine client or classmate discovery conversation.
- Record actual feedback and requirements.
- Prepare a proposal based on validated needs, if applicable.

## 12. Evidence Integrity Statement

This document separates verified technical implementation from pending customer-discovery and commercial-validation activities.

All demonstrated records are based on observed application outputs. No invented client conversations, fabricated testimonials, unverified pricing agreements, or unperformed evaluation results are presented as completed evidence.

**Project status:** Step 21 application deployed; client discovery, formal acceptance, and remaining evaluation evidence pending.
