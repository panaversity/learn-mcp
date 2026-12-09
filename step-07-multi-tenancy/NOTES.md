Live MCP server: https://learn-mcp-step-07.aqma.workers.dev/mcp

# Step 07 notes: multi-tenancy

- Decision record and cross-tenant test results: [TENANCY.md](TENANCY.md). `npm test`: 91 of 91 passing on 2026-12-01.
- Shared tier: Neon project `learn-mcp`, branches `step-07` (production) and `step-07-dev`, Hyperdrive `learn-mcp-step-07` (binding `HYPERDRIVE`).
- Dedicated tier: Neon project `learn-mcp-enterprise`, default branch (production) and `step-07-dev`, Hyperdrive `learn-mcp-step-07-enterprise` (binding `HYPERDRIVE_ENTERPRISE`).
- Auth: D1 `learn-mcp-auth-step-07`. Settings cache: KV `learn-mcp-step-07-config` (binding `CONFIG`).
- Prompt 6 (optional per-company SSO) was not built.

## Setting up two companies in production

1. Connect the server in Claude as user 1 and in ChatGPT as user 2 (two different emails). Each sign-up creates a personal company.
2. List the company ids: `npx wrangler d1 execute learn-mcp-auth-step-07 --remote --command "select id, name from organization"`
3. Shared company (user 1): `npm run db:seed:production -- <company 1 id>`
4. Dedicated company (user 2): `npm run tenant:set-tier:production -- <company 2 id> dedicated enterprise`, then `npm run db:seed:production -- <company 2 id> --db=enterprise`

## Confirming which database each company reached

- `npx wrangler tail learn-mcp-step-07` prints one `tenant_resolved` line per request, with `tier` and `database` (`HYPERDRIVE` or `HYPERDRIVE_ENTERPRISE`).
- `npm run tenant:set-tier:production -- --list` shows which companies are dedicated.
- In each Neon project's SQL editor (owner role): `select org_id, count(*) from orders group by org_id;` After `create_order` in the dedicated company, its count goes up only in `learn-mcp-enterprise`.
