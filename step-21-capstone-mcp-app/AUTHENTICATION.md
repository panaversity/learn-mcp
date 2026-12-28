# Authentication and authorization

## Current implementation

- Better Auth is configured in `src/auth.ts` with Cloudflare D1, the Organization plugin, JWT plugin and dedicated MCP OAuth plugin.
- The Worker serves Better Auth endpoints under `/api/auth/*` and discovery endpoints under `/.well-known/*`.
- `/mcp` accepts only HTTP POST and is wrapped by `requireMcpAuth`.
- Access tokens are checked for signature, issuer, expiry, audience and the required `mcp:tools` scope.
- Verified OAuth subject is projected into MCP SDK v2 `http.authInfo.extra.subject`.
- Email sign-in, sign-up, organization onboarding and OAuth consent pages are authored. The consent page verifies the signed query and retrieves the client record server-side. Email verification is currently disabled for development; production must enable it and configure a trusted email delivery provider.
- `afterCreateOrganization` invokes a restricted Neon provisioning function to create the tenant company and `auth_company_map` row.
- `src/membership.ts` checks the verified subject against the Better Auth D1 `member` table, maps approved roles, then resolves the Neon company UUID.
- All business tools, resources and prompts use that membership resolver before tenant-scoped database access.

## Required setup

1. Create a Cloudflare D1 database named `stockroom-auth` and replace the placeholder ID in `wrangler.jsonc`.
2. Generate the Better Auth schema from `src/auth.schema.ts` using the Better Auth CLI, save it under `d1/migrations`, and apply it to D1.
3. Create the restricted Neon onboarding role described in `DATABASE.md`; it must have only EXECUTE on `provision_stockroom_company(text,text)`.
4. Set `BETTER_AUTH_SECRET`, `DATABASE_URL` and `ONBOARDING_DATABASE_URL` as Worker secrets.
5. Set `BASE_URL` and `MCP_RESOURCE` to the actual HTTPS Worker origin and exact `/mcp` resource URL.
6. Apply both Neon migrations and create the separate non-owner runtime role with no RLS bypass.
7. Create organizations through `/onboarding`; the Better Auth hook provisions the matching Neon company automatically.

## Role mapping

Better Auth's default Organization roles map to product roles: `owner` and `admin` become `manager`; `member` becomes `staff`; all other roles are denied. Organization ID is a selection hint only; D1 membership for the verified OAuth subject must be confirmed first.

## Client registration security

CIMD is the recommended current MCP client registration method, but its secure metadata fetch transport is not implemented for this Cloudflare Workers runtime. The Node-only transport must not be copied into Workers. A DNS pre-check followed by standard `fetch()` is also unsafe because it does not pin the connected peer and permits DNS rebinding.

The full platform/security decision, safe completion paths and acceptance tests are recorded in `CIMD_WORKER_DECISION.md`. This is a deliberate fail-closed blocker, not an implemented transport.

Dynamic Client Registration remains disabled. Do not enable unauthenticated DCR as a shortcut. Do not claim Claude/ChatGPT CIMD OAuth compatibility until a pinned-IP transport is independently reviewed and tested on the production Workers edge.

## Known blockers

- Better Auth D1 schema is generated and committed as `d1/migrations/0001_auth_schema.sql`, but it has not been applied; D1 and Neon cloud resources are not provisioned.
- Worker-safe CIMD client registration transport is missing.
- Email verification is disabled; production account creation needs an email delivery provider and verified-email policy.
- OAuth flow, sign-in/consent pages and the organization provisioning hook have not passed end-to-end tests against real D1/Neon resources.
- Neon migrations and runtime/onboarding role grants have not been executed.
- Inventory tools are registered behind OAuth, but tenant data calls cannot succeed until D1 schema, Neon schema and organization mapping are provisioned.
- Claude/ChatGPT connection tests and MCP Apps rendering have not been performed.

This is an implementation foundation, not a production-ready authentication deployment.
