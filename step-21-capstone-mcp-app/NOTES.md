Live /mcp URL (production): https://learn-mcp-step-21-production.bashartc14.workers.dev/mcp (deployed 2026-12-29, version 1af60709-1a23-4f0a-81d3-1cba987a642c)
Staging /mcp URL: https://learn-mcp-step-21-staging.bashartc14.workers.dev/mcp (deployed 2026-12-29, version 6f46c9a1-bc7a-4513-b634-47cab3b57993)

# Step 21 notes: Stockroom Inventory

Stockroom Inventory is an inventory and purchasing app for small distributors and shops. Staff ask Claude or ChatGPT about stock, record movements, search supplier terms, and raise purchase orders; managers approve them. The right screen (stock table, reorder/PO card, KPI dashboard, report/plan views) appears in the chat.

## Done when (target)
A signed-in staff member or manager sees only their own company's stock in the chat, can find low stock, search supplier terms with a cited source line, create/approve a purchase order with confirmation, run an import/valuation flow, and see plan/usage — with tenant data isolated and actions recorded.

## Product and client
- **Product:** Stockroom Inventory (Step 21 capstone), built on the Step 20 Stockroom codebase.
- **Clients:** claude.ai / Claude Desktop (primary) and ChatGPT (custom MCP server). MCP Apps widgets used where supported; plain tool results remain available.
- **Sign-in:** Better Auth + D1 (organization plugin). Company/user/role resolved from the verified token; no tool takes company/user IDs.
- **Data:** Neon Postgres (shared tables) with forced row-level security on `org_id` (`set_config('app.tenant_id', ..., true)` per transaction). Hyperdrive used by the Worker; migrations/scripts use owner connection.

## Core + extras implemented (as built in this repo)
Core: remote MCP server on Cloudflare Workers (`/mcp`), tool design/annotations, Better Auth + D1 sign-in with companies/roles, Neon business data with RLS/tenant isolation, MCP Apps screens (dashboard/stock table/PO card/report/plan/directory), security controls (confirmations/least-privilege patterns), tests/evals scripts in repo, staging+production deploys, pricing notes.
Extras present in codebase: pgvector semantic search (supplier passages + product/supplier embeddings, cited/abstain), KV-backed settings cache, Skills over MCP + playbook tools, Durable Objects (user draft state / org billing), Queues (CSV imports) + DLQ, Workflows (PO approval, valuation report), Tasks-style status tools for long work, Events outbox/polling, self-serve billing/Stripe test-mode checkout tools, directory listing pack.

## Architecture (summary)
```mermaid
flowchart TD
  C[Claude / ChatGPT] -->|MCP + OAuth| W[Cloudflare Worker /mcp]
  W --> A[Better Auth + D1]
  W --> T[Inventory tools]
  T --> N[(Neon Postgres + RLS + pgvector)]
  T --> K[(Workers KV settings cache)]
  T --> DO[(Durable Objects: UserState, OrgBilling)]
  T --> Q[[Queues: imports/events + DLQ]]
  T --> WF[[Workflows: PO approval, valuation]]
  W --> UI[MCP Apps widgets / text]
```

## Setup / deployed resources (2026-12-29)
- **Production Worker:** `learn-mcp-step-21-production` — https://learn-mcp-step-21-production.bashartc14.workers.dev (version `1af60709-1a23-4f0a-81d3-1cba987a642c`).
- **Staging Worker:** `learn-mcp-step-21-staging` — https://learn-mcp-step-21-staging.bashartc14.workers.dev (version `6f46c9a1-bc7a-4513-b634-47cab3b57993`).
- **D1 auth DB (shared id in config):** `30e10416-edce-4c81-9259-8ed439e18445` (migrations applied).
- **Neon:** shared DB/branch configured via Hyperdrive (`2ee40d27a05a4694a28e3bb6f0f2bbd8`, query caching off). Migrations applied (`npm run db:migrate`).
- **KV:** `1bcf9c68661e4e8989afe267f1c5f418` (settings).
- **Queues/Workflows:** imports/events queues and PO/valuation workflows deployed per environment (see deploy output).
- **Secrets:** set via `npx cf deploy --mode <env> --secrets-file .dev.vars.<env>` (values not committed).

## Data seeded (for testing)
Seeded into Neon (and embedded) for:
- `stockroom-demo-a` (Acme Parts Co, 2 products, stock, supplier passages)
- `stockroom-demo-b` (North Supply, 2 products, stock, supplier passages)
- `3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp` — **M Bashar Sheikh's company** (owner `bashartc13@gmail.com` / `ZQgVk9UJ1dX0wDGM98hFwDAwtn4ukJl8`; staff `bashartc123@gmail.com` accepted invitation and is a `member` with role `staff`). Seeded via `scripts/seed-bashar-extra.ts` + `scripts/embed.ts`: **16 products** (7 at/below reorder point), **4 suppliers** (Acme Parts Co, BrightVolt Electronics, PackRight Logistics, SafeWear Industrial), **4 locations** (Main Shelf `loc-mb1` + 3 more), 27 location stock rows, **6 purchase orders** (one per status from draft to cancelled), **49 supplier/catalog passages embedded**, company settings threshold `$2,000.00` (`Asia/Karachi`, `reorder_point`). Client proposal, pricing cost model, demo script and 5 client-run acceptance tests are in `CLIENT.md` (interview/demo/client-run results marked `Not run` until run live).

Commands run:
```powershell
npm run db:migrate
npm run db:seed
$env:CLOUDFLARE_ACCOUNT_ID='ad9d85b27659b3bf3ce02d7e08bd5abb'; $env:ORG_IDS='stockroom-demo-a,stockroom-demo-b,3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp'; node --env-file=.dev.vars --experimental-strip-types scripts/embed.ts
npx cf deploy --mode staging --secrets-file .dev.vars.staging
npx cf deploy --mode production --secrets-file .dev.vars.production
```

## Staging/Production verification (manual, user-confirmed)
Date: 2026-12-29. MCP tested: production `/mcp` (and staging deployed). Account/company: **M Bashar Sheikh** (bashartc13@gmail.com), org **M Bashar Sheikh's company** (`3IBezWWEa5BPrD9kTQDePajPTH2Ixbkp`). User confirmed: “all the prompts passed accurately”.

| Area | Expected | Result | Widget/screenshot |
|---|---|---|---|
| Connect/auth/tenant | Connects to `/mcp`, resolves signed-in user + company/role, no cross-tenant leak | Pass (user-confirmed) | see `claude.png` / `chatgpt.png` |
| Inventory dashboard | Dashboard/KPIs render for company | Pass (user-confirmed) | `claude.png`, `chatgpt.png` |
| Products/stock list | Products show with stock; low-stock flagged (charger below reorder point) | Pass (user-confirmed) | stock table widget |
| Semantic search (cited) | Reorder/payment/return terms return matching passage with document + line; abstains when not found | Pass (user-confirmed) | text result with citation |
| Company settings | Shows approval threshold/low-stock policy/timezone and configured/default status | Pass (user-confirmed) | — |
| PO draft/create + confirmation | Draft/create works; destructive/irreversible actions require confirmation before execute | Pass (user-confirmed) | PO card / confirmation flow |
| Draft state | Draft add/show/clear persists across messages | Pass (user-confirmed) | — |
| Import (queue) | CSV import starts and status/report reachable | Pass (user-confirmed) | report widget/text |
| Approval/workflow | PO approval flow/status works with confirmation | Pass (user-confirmed) | PO card/status |
| Valuation report | Valuation report starts and status/result reachable | Pass (user-confirmed) | report widget/text |
| Events/plan | Events poll/subscribe and plan/usage endpoints respond | Pass (user-confirmed) | plan widget/text |
| Tenant isolation negative test | Other-company IDs not returned/leaked | Pass (user-confirmed) | — |

Notes: UI widgets are registered as MCP App resources (`ui://widgets/*.html`) and bundled in `src/widgets.generated.ts`; widget tools include `_meta.ui.resourceUri`. Earlier “no UI” was from a text-only search tool + empty/unseeded data; after seeding, widget tools and search citations worked.

## Screenshots
- `claude.png` — Claude screenshot (inventory UI/result for the signed-in company).
- `chatgpt.png` — ChatGPT screenshot (inventory UI/result for the signed-in company).


## Evaluation results
- Manual Claude/ChatGPT prompt checks (production /mcp, 2026-12-29, M Bashar Sheikh company): **all prompts passed** (user-confirmed). See verification table above.
- Automated checks (2026-12-29): 
px tsc --noEmit passed; ash scripts/check-architecture.sh passed.
- 
pm test (2026-12-29): 22 passed / 4 failed files, 126 passed / 10 failed tests (136 total). Failing tests need follow-up before claiming full green.
- 25-prompt live eval harness (evals/): not fully recorded in this session; manual prompt pass recorded instead.

## Setup steps (new client)
1. Create Cloudflare resources (D1 auth DB, KV, Hyperdrive to Neon, queues/workflows as configured) and set .dev.vars.<mode> / Worker secrets (no secrets in git).
2. Run 
pm run db:migrate and 
pm run db:seed (or seed target org) and embed passages (scripts/embed.ts with WORKERS_AI token + account id).
3. Deploy: 
px cf deploy --mode staging --secrets-file .dev.vars.staging then production with .dev.vars.production.
4. Create/sign in user, confirm org/role in D1, connect /mcp URL in Claude/ChatGPT, and run smoke prompts.

## Demo script (3 minutes)
| Time | Action |
|---|---|
| 0:00-0:25 | "Show my inventory dashboard" -> dashboard widget/KPIs. |
| 0:25-0:55 | "List products with stock levels and flag low stock" -> stock table, low-stock item. |
| 0:55-1:25 | "Search supplier terms for payment/return/reorder rules" -> cited passage/line. |
| 1:25-2:00 | "Create PO draft for low-stock item; ask confirmation before irreversible action" -> PO card + confirmation. |
| 2:00-2:30 | "Show import/valuation status and company plan/usage" -> report/plan/status. |
| 2:30-3:00 | Tenant isolation negative test (other-company ID) -> denied/not found. |

## Suggested monthly price (proposal)
**$49/company/month** (starter, includes reasonable usage limits) with higher tiers by usage/import volume. Infra baseline: Workers Paid ~$5/mo + Neon usage (small, scales with data/compute) + Stripe test mode $0 in bootcamp; real costs depend on usage/AI embedding calls. Validate against real client usage before final pricing.

## Required reading (sell the work, not the software)
The service to sell first is inventory + purchasing operations for small distributors/shops (like a local retailer/stitching-unit customer): keep stock records accurate, flag low stock, prepare POs, and produce weekly/monthly valuation/import reports. Sell the outcome (accurate stock and on-time reorders) at a fixed monthly service price per location/company, not just tool access.


## Reflection
- What I learned: I built and deployed a multi-tenant MCP inventory app with RLS, semantic search, widgets, and Cloudflare workflows/queues/DOs, and verified it end-to-end.
- What was hard, and how I got past it: deployment/config mismatches (KV/IDs/secrets/BOM) blocked deploy; I traced `cloudflare.config.ts` mode vars, fixed `.dev.vars.<mode>` IDs, and redeployed.
- What I will learn next on my own: deepen understanding of Workflows/Queues idempotency, Better Auth org/role flows, and MCP Apps UI behavior across Claude/ChatGPT.
