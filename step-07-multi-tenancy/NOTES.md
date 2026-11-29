Live `/mcp` URL: `https://learn-mcp-step-07.taha12ok-mcp.workers.dev/mcp`

# Step 07: Multi-Tenant MCP Server and Databases

Date: [FILL: day you deployed]

> Draft. Every `[FILL]` and every unchecked box must match what you really built and tested. Delete this line when done.

## What this step adds

- `TENANCY.md`: the comparison of the three isolation models and my decision (shared tables with row-level security for most companies, a dedicated Neon database for an enterprise tier).
- A tenant module that resolves `{ orgId, userId, role, tier }` once per request from the verified token. [FILL: file name]
- Helpers `tenantKey()`, `tenantObjectName()` and the `TenantEnvelope` type for later steps. [FILL: file name]
- A tenant router: shared-tier companies use the shared Hyperdrive config with the company set for one transaction, and an enterprise company uses its own Hyperdrive config to its own database. [FILL: file name]
- A `tenants` table (`org_id`, `tier`, database binding name) and a script that applies the same migrations to every tenant database. [FILL: migration and script names]
- Company tools: `list_my_companies`, `get_company_settings`, `update_company_settings` (admin only, cached in KV under `org:<orgId>:settings`), `invite_member`, `remove_member` (admin only). [FILL: tick what exists]
- `tests/tenancy/`: a cross-tenant suite with one shared-tier and one dedicated-tier company.

## Tools

Everything from step 06 (`describe_schema`, `list_orders`, `list_customers`, `list_products`, `get_sales_summary`, `create_order`, `answer_business_question`, `compare_designs`, `seed_my_company_data`, `list_company_members`) plus the company tools above.

## How I ran it

```bash
# Neon console: branch `step-07` from `step-06`, plus a second database `stockroom_enterprise` on it.
npx wrangler d1 create learn-mcp-step-07-auth        # paste database_id into wrangler.jsonc
npx wrangler kv namespace create SETTINGS            # paste id into wrangler.jsonc
npx wrangler hyperdrive create stockroom-step-07 --connection-string="<step-07 branch, pooled>"
npx wrangler hyperdrive create stockroom-step-07-enterprise --connection-string="<stockroom_enterprise, pooled>"
npx wrangler hyperdrive update <id> --caching-disabled     # for every config
# a connector role (`stockroom_app`, no BYPASSRLS, not the owner) created with SQL, then both
# Hyperdrive configs switched to it:
npx wrangler hyperdrive update <id> --origin-user stockroom_app --origin-password <password>
npx wrangler d1 migrations apply learn-mcp-step-07-auth --remote
npx wrangler secret put BETTER_AUTH_SECRET
# .dev.vars (local only): BETTER_AUTH_SECRET, BETTER_AUTH_URL, NEON_DATABASE_URL (owner, for migrations),
# CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE (connector role)
npm run db:migrate
npm run deploy
```

## How I tested it

- `npm run typecheck`: [FILL: clean or errors]
- `npm test`: [FILL: N tests pass, in how many files]
- Cross-tenant suite in `tests/tenancy/`: [FILL: result, see TENANCY.md section 7]
- Manual test in Claude and ChatGPT with two users in different companies: see `claude.png` and `chatgpt.png`. [FILL: what each screenshot shows]

## Prompts that work in both clients

1. "List my orders, 10 at a time, newest first."
2. "Show me my company's settings." and, as a member, "Change my company's currency to PKR." (refused)
3. As an admin, "Change my company's currency to PKR." (works)
4. "Show me order <an order ID from the other company>." (refused)

[FILL: replace with the prompts you really used]

## Decisions worth remembering

- **Shared tables with row-level security by default, a dedicated database for the enterprise tier**, behind one router so no tool knows which tier it is using.
- **The company comes only from the verified token**, chosen when the user connects. Membership and role are re-read from the database on every request.
- **The Worker connects as a connector role** (`stockroom_app`: no `BYPASSRLS`, not the table owner). The owner role runs migrations only. With the owner role, row-level security would not protect anything.
- **Hyperdrive query caching is off** on every config, because a cached answer is keyed by the SQL and could hand one company another company's rows.
- **One Neon branch, one D1 database and one Hyperdrive config per step**, so step 06 keeps working while it is graded.

## Problems I hit and how I fixed them

- **Authorization failed in Claude** (step 06). The Worker log showed `Failed to decrypt private key`. I had changed `BETTER_AUTH_SECRET` after the first signing key was created. Fix: `delete from jwks` in the remote D1 database, then connect again. Lesson: do not change this secret, or clear `jwks` first.
- **Auth tables missing on a new D1 database.** `npm run db:migrate` is for Neon in this step, so the D1 tables need `wrangler d1 migrations apply ... --remote` separately.
- **The enterprise Hyperdrive config pointed at the wrong database** (`neondb` instead of `stockroom_enterprise`). `wrangler hyperdrive list` showed it. Fix: `wrangler hyperdrive update <id> --database stockroom_enterprise`.
- **Hyperdrive caching was still on for step 06.** Fixed with `--caching-disabled`. The flag is spelled `--caching-disabled`, not `--caching-disable`.
- **Extra bindings added by Wrangler.** `d1 create` and `kv namespace create` added a duplicate D1 binding and `"remote": true`. I removed both so local tests never touch real KV.
- **Screenshots must be named in lowercase** (`claude.png`, `chatgpt.png`), because `.PNG` and `.png` are different names on GitHub.
- [FILL: add anything else that went wrong in step 07 and how you fixed it]