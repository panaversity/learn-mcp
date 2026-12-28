# Step 21 Stockroom Inventory — Rebuild Plan

## Repository baseline

This is a clean rebuild on branch `feat/step-21-stockroom-rebuild`. The fork did not contain the Step 19 or Step 20 application source files when inspected. The existing course READMEs are being preserved. This rebuild must not be represented as a direct continuation of the missing Step 20 code.

## Product goal

Build a tenant-isolated, AI-native stockroom inventory and purchasing service for small distributors and retailers. Staff should be able to query stock, inspect products and suppliers, and prepare purchase orders through an MCP-compatible interface with task-specific UI.

## Constraints and honest status

- No Step 19/20 source code was supplied or present in the fork at project start.
- This branch is isolated from `main`; no changes are being made to the default branch.
- No credentials, API keys, database URLs, or tokens belong in Git.
- A live deployment cannot be claimed until Cloudflare/Neon accounts, secrets, deployment, and endpoint checks are completed.
- The course's prescribed Step 20 copy-forward step is unavailable; request mentor confirmation that a documented clean rebuild is acceptable.

## Planned milestones

1. **Foundation:** confirm runtime/dependency versions, create the Worker project, add safe environment templates and local instructions.
2. **Identity and tenancy:** company membership, staff/manager roles, and tenant-scoped access checks.
3. **Inventory domain:** normalized products, suppliers, stock movements, and purchase orders.
4. **MCP interface:** read/write tools, input validation, recoverable errors, annotations, and confirmation before consequential actions.
5. **Generative UI:** stock list, reorder form, purchase-order summary, and KPI dashboard; test intent-to-screen selection.
6. **Security and tests:** cross-tenant isolation, authorization, injection cases, and integration tests.
7. **Operations and handoff:** deployment guide, observability, pricing/cost notes, client acceptance tests, demo checklist, and release steps.

## Initial architecture direction

- Cloudflare Workers for the remote MCP endpoint.
- Neon Postgres for normalized business data.
- Better Auth organization membership for sign-in and company roles, subject to compatibility verification before implementation.
- All data access must derive the active company from authenticated context; never trust a caller-supplied company ID as authorization.
- UI resources and tool outputs must avoid leaking records across tenants.

## Definition of done

The project is not complete until automated tests demonstrate tenant isolation and role enforcement, core inventory workflows work end-to-end, at least two justified extras are documented, the MCP endpoint is deployed and verified, and the required course evidence is present. Missing credentials or external account setup must be reported as blockers, not simulated as successful deployment.
