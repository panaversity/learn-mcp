# Implementation status

## Repository work completed

- Cloudflare Worker + stateless MCP SDK v2 foundation; public `/health` and POST-only `/mcp`.
- Better Auth runtime factory backed by a Cloudflare D1 binding, Organization and JWT plugins, and MCP OAuth plugin.
- `requireMcpAuth` protects the MCP route; sign-in/sign-up pages and a signed-query-verified consent page are authored.
- Neon schema and RLS migrations for companies, products, suppliers, stock movements, purchase orders, order items, and organization routing.
- D1 membership resolver maps Better Auth owner/admin/member to Stockroom manager/staff, then resolves a Neon company mapping.
- Better Auth `afterCreateOrganization` hook calls a restricted Neon provisioning function; the function is idempotent and serializes concurrent requests.
- Authenticated MCP tools authored: list/create products, get stock balances, record stock movement, list/create suppliers, list/create draft purchase orders, open reorder form, and inventory KPI summary.
- Tenant-scoped MCP resources authored: product catalog and supplier terms.
- Starter prompts authored: weekly stock check and manager reorder plan.
- Four MCP Apps views authored and linked to tools: stock table, reorder form, purchase-order card and KPI dashboard; text-only tool fallbacks remain available.
- Supplier list uses a company-keyed Cloudflare KV cache with a 60-second TTL and database fallback.
- Product, supplier, stock-movement and draft purchase-order writes append tenant-scoped audit events atomically.
- Stock-movement confirmation uses modern MCP `input_required`, HMAC-signed user-bound request state and a unique operation ID to prevent replayed duplicate ledger entries.
- Unit tests for identity/role mapping and role guards; GitHub Actions workflow runs typecheck and unit tests.
- Setup, security, client brief, architecture and evaluation notes documented.

## Not yet implemented or verified

- Worker-safe CIMD client-metadata transport remains blocked by the runtime's lack of a supported pinned-IP HTTPS Fetch contract. The security decision and acceptance criteria are documented in `CIMD_WORKER_DECISION.md`; no insecure DNS-check-plus-fetch workaround is used. DCR remains disabled; current CIMD client authorization is not ready.
- Better Auth D1 schema is generated and committed; remote D1 resource provisioning and migration application remain pending.
- Neon migrations, runtime/onboarding roles and organization provisioning have not been executed against a live database; the trusted hook and SQL function are authored.
- MCP Apps screens are authored and bundled; GitHub Actions TypeScript/build checks and unit tests passed at commit `c2a8a29`, but host rendering has not been verified.
- Re-run CI on the latest documentation-only branch head.
- Two-tenant RLS SQL integration test is authored but not run against Neon.
- OAuth end-to-end tests in Claude/ChatGPT, Cloudflare deployment and live endpoint verification.
- Client discovery interview, validated pricing, screenshots and demo video.

## Required next steps

1. Re-run CI on the latest branch head.
2. Create D1/KV/Neon resources and apply generated D1 schema plus Neon migrations.
3. Implement secure CIMD transport; DCR remains disabled.
4. Verify the restricted organization-provisioning hook and tenant isolation with two test organizations.
5. Validate the four MCP Apps screens and run the 25-prompt tool/screen evaluation.
6. Deploy staging, validate in Claude and ChatGPT, then prepare production handover.
