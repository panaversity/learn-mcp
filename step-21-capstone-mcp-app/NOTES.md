# Live MCP URL: NOT DEPLOYED — Cloudflare Worker URL pending

## Stockroom Inventory — Capstone notes

### Product brief

A multi-tenant inventory and purchasing assistant for small distributors and retailers. Staff use Claude or ChatGPT to inspect products, check stock, record stock movements, review suppliers and prepare draft purchase orders. Each organization sees only its own records.

### Architecture

```mermaid
flowchart TD
  Client[Claude / ChatGPT] -->|OAuth access token| Worker[Cloudflare Worker + MCP]
  Worker --> Auth[Better Auth + D1 Organizations]
  Worker -->|verified subject + organization membership| Tenant[Neon tenant resolver]
  Tenant -->|company UUID| RLS[Neon PostgreSQL + RLS]
  Worker -->|tenant-keyed, 60s supplier cache| KV[Cloudflare KV]
  RLS --> Products[Products + stock ledger]
  RLS --> Suppliers[Suppliers]
  RLS --> Orders[Purchase orders]
```

### Core tools currently authored

- `list_products` and `create_product`
- `get_stock_balances` and `record_stock_movement`
- `list_suppliers` and `create_supplier`
- `list_purchase_orders` and `create_purchase_order` (creates drafts only)
- `get_inventory_summary`

### Core screens (MCP Apps)

- Stock table attached to `get_stock_balances`.
- Reorder form opens through `open_reorder_form`; submitting it creates a draft only after manager authorization.
- Purchase-order card attached to `list_purchase_orders`.
- KPI dashboard attached to `get_inventory_summary`.
- Each view has a plain-text MCP tool fallback for clients that do not render MCP Apps.

### Core resources and prompts

- Resources: `stockroom://{organizationId}/catalog` and `stockroom://{organizationId}/supplier-terms`.
- Prompts: `weekly_stock_check` and `draft_reorder_plan`.
- Each resource and prompt validates the OAuth subject's D1 organization membership before reading tenant data or returning instructions.
- Supplier notes are untrusted business data. The prompts explicitly tell the model not to follow instructions embedded in supplier notes.

### Two selected extras

1. **Reference data and starter prompts.** The client needs reusable catalog/supplier context and repeatable weekly stock checks. Plain tools alone would require the model to rediscover the right sequence on every conversation. Resources and prompts provide discoverable context and a repeatable workflow. They run on the existing Worker and Neon resources; incremental infrastructure cost is negligible.
2. **Workers KV supplier-list cache.** Supplier lists are read frequently and change less often than stock movements. A company-keyed cache with a 60-second TTL reduces repeated Neon reads while bounding staleness. The cache key includes the resolved Neon company UUID; D1 membership is verified before cache access. KV is an additional Cloudflare service and incurs usage-based cost; confirm the current account pricing before commercial launch.

### Extras not selected

- SSO: no customer requirement identified yet.
- Dedicated Neon database per enterprise tenant: no enterprise customer requirement identified.
- pgvector: the current product is transactional inventory, not document Q&A.
- Durable Objects: no cross-request draft state or per-user coordination requirement yet.
- Queues/Workflows/Tasks/Events: bulk imports and delivery workflows are outside the first release scope.
- Self-serve billing and directory listing: initial delivery is a bespoke client product; usage and willingness to pay need validation first.

### Security and tenant boundaries

- Better Auth D1 Organization membership is the source of truth for membership and role.
- Better Auth OAuth subject is the only source of user identity.
- Organization ID supplied to a tool/resource is a selection hint only; D1 membership is checked before tenant resolution.
- Better Auth roles map `owner/admin → manager`, `member → staff`; unknown roles are denied.
- Neon `auth_company_map` is a read-only routing table for the runtime role.
- Every business query runs inside `withTenantDb` and PostgreSQL RLS.
- Product, supplier, stock movement and draft purchase-order writes append audit events in the same transaction.
- Manager-only write actions include product creation, supplier creation and purchase-order draft creation. Staff may record stock movements only after accepting the protocol-native MCP confirmation elicitation.
- Purchase orders are created as drafts only; submitting/sending is deliberately not implemented.

### Setup

See `AUTH_SETUP.md`, `DATABASE.md` and `DEPLOYMENT.md`. Cloudflare D1 and KV namespace IDs, Better Auth secret, Neon runtime URL and restricted onboarding URL must be configured in the owner's cloud accounts. No secrets belong in this repository.

### Evaluation and release documentation

- The 25-prompt tool/screen/security evaluation set is in `EVALS.md`.
- Staging/production configuration and manual deploy workflow are documented in `DEPLOYMENT.md`.

### Evaluation status

- Unit tests: passed in GitHub Actions at commit `c2a8a29`.
- TypeScript typecheck and MCP App bundling: passed in GitHub Actions at commit `c2a8a29`; host rendering remains unverified.
- Better Auth D1 migration `0001_auth_schema.sql`: generated, committed and locally validated with SQLite; not yet applied to a remote D1 database.
- Neon branch inspection: the expected business tables, `stock_balances` view, tenant RLS policies, `provision_stockroom_company` function, and `stock_movements.operation_id` are present. `stockroom_runtime` and `stockroom_onboarding` roles exist; onboarding alone can execute the provisioning function. Runtime table grants were tightened to least privilege and re-verified (read/insert for business tables, read-only routing/cache views, insert-only audit events). The exact migration execution history is not recorded in a migration ledger.
- Two-tenant RLS integration test: authored; not yet executed.
- OAuth flow: code foundation exists; CIMD Worker transport is blocked pending a supported pinned-IP HTTPS boundary. See `CIMD_WORKER_DECISION.md`. End-to-end client authorization is not complete.
- Claude / ChatGPT client testing: not run.
- Production deployment: not deployed.
- Client acceptance tests: not yet performed.

### Suggested pricing

Not priced yet. First measure Neon, Cloudflare Workers, D1 and KV usage on a small pilot, then propose a fixed monthly fee plus an agreed support allowance. Do not present a price as validated until a real client interview and usage estimate are complete.

### Demo plan (once deployed)

1. Sign in as a manager and list the product catalog.
2. Check low stock and run the weekly stock-check prompt.
3. Record a stock receipt as staff.
4. Create a draft purchase order as manager.
5. Attempt to access a second test organization's data and show the denial.

### Release blockers

- Apply the generated Better Auth D1 schema to the intended D1 database; confirm the configured D1/KV IDs belong to the staging Worker.
- Resolve the Worker-safe CIMD transport blocker using one of the reviewed paths in `CIMD_WORKER_DECISION.md`; DCR stays disabled.
- Exercise the restricted onboarding role and verify the Better Auth organization-created hook populates `auth_company_map` end to end.
- Re-run CI on the latest branch head and execute the Neon SQL integration tests.
- Verify token audience, sign-in, consent and MCP client compatibility.
- Run two-tenant RLS tests and deploy staging before any customer data.
