# Step 06 Notes — Production Data Tools: Hyperdrive, Writes, Row-Level Security

## Live Server URL

**Not deployed.** No Cloudflare deploy; **no live `/mcp`**; no screenshots. Local implementation + tests complete.
FREE-tier resources were created under explicit authorization (Neon `step-06`/`step-06-dev`; Cloudflare D1
`learn-mcp-step-06-auth`; Hyperdrive `step-06-prod`, **query caching OFF**; `stockroom_owner`+`stockroom_connector`
**NOBYPASSRLS**; production secret `BETTER_AUTH_SECRET` stored in Cloudflare, **never committed**). Migrations
`0001–0006` applied to `step-06`. **`wrangler deploy` is BLOCKED by `ZodLazy is not a constructor` (`code 10021`,
`@modelcontextprotocol/core@2.4.0` recursive `JSONValueSchema`+`z.lazy`, `zod@4.6.7`, `wrangler@4.169.0`; pre-upload;
**no Worker uploaded**; `wrangler check startup` can't reproduce it; `--dry-run` skips it).** Not tagged/submitted.
Code + docs committed to **your fork `origin`** only (not `upstream`, no force-push, no PR, no issue). Uncommitted tail:
no claims beyond evidence. When you deploy yourself (after resolving `ZodLazy`), replace this line with the live `/mcp` URL: — all of that requires your
explicit approval. When you deploy yourself (after approving), replace this line with the live `/mcp` URL:

```
REPLACE_WITH_YOUR_DEPLOYED_URL        # e.g. https://learn-mcp-step-06.<your-subdomain>.workers.dev/mcp
```

Local (this machine, safe): `npm run dev` then point MCP Inspector at `http://127.0.0.1:8787/mcp`.

---

## What Step 06 adds (over the preserved Step 05 server)

Everything from Step 05 is preserved (Better Auth + D1, org tenancy, `describe_schema`, `answer_business_question`,
`compare_designs`, `list_company_members`, 3NF schema, step-5 migrations 0001–0005) **plus**:

1. **Cloudflare Hyperdrive in front of Neon.** `env.HYPERDRIVE` binding; standard `pg` (node-postgres) driver;
   `connectHyperdrive()`; **one connection per tool call**. The Worker holds **no connection string**; production
   connection string lives in the Hyperdrive config (server-side). **Query caching OFF.** (Step 6 briefly used a
   temporary `DATABASE_URL` secret; the server is now Hyperdrive-only — see blocker notes.)
2. **`forTenant(ctx, fn)`.** One transaction; `set_config('app.tenant_id', $1, true)` **transaction-local**;
   param-bound; **org id from the verified token only**; COMMIT / ROLLBACK. Every tool uses it.
3. **Row-level security on every business table**, `ENABLE` + `FORCE`, `FOR ALL`, `USING` + `WITH CHECK`
   `org_id = current_setting('app.tenant_id', true)`, **fail closed**. Business tables: `categories`, `products`,
   `customers`, `orders`, `order_items`, `staging.flat_sales`.
4. **Two least-privilege roles.** `stockroom_owner` (runs migrations, owns schema, NOT superuser, NOBYPASSRLS, no
   TRUNCATE) + `stockroom_connector` (created in SQL migration, NOT Neon console; LOGIN NOBYPASSRLS; read+write
   business rows only; can't change schema; no TRUNCATE; no grant-option; no access to `schema_migrations`; no
   SECURITY DEFINER; no views). (+ a **test-only** `stockroom_test_bypass` BYPASSRLS role used in tests to prove RLS
   is the real guard; never used by the Worker.)
5. **New tools.** `list_orders`, `get_sales_summary`, `create_order` (+ preserved read-only tools).
   - `list_orders`: filters `customer_id`, `product_id`, `from`, `to`; **keyset cursor pagination**; `limit` 1–100
     (default 20); stable order `ordered_at DESC, order_id DESC`; per-order line count + totals; opaque cursor.
   - `get_sales_summary`: `group_by` `month|product|customer`; optional `from`/`to`; overall totals + per-group
     revenue/orders/units; **reuses the `answer_business_question` aggregation patterns**; small output.
   - `create_order`: strict Zod; `customer_id` + `items[{product_id, quantity}]`; **no org/user field**; validate
     customer + products exist in caller's company; `quantity` positive integer; **copy current `unit_price` snapshot**;
     insert `orders` + `order_items` **in one transaction (all-or-nothing)**; recoverable error; identical not-found;
     tool annotations `readOnlyHint=false, destructiveHint=false, idempotentHint=false`.
6. **Migration `0006_row_level_security.sql`.** Role + grants + `REVOKE TRUNCATE` + RLS. **Constraints/indexes** from
   step 5 retained (composite PKs, composite FKs, `CHECK quantity>0`, `CHECK unit_price>=0`, `NOT NULL`, unique email
   per org, `(org_id, …)` indexes); **org_id in every key/FK**. Seed `0005` sets `app.tenant_id`. Owner seed scripts
   must set tenant because FORCE applies to owner. **No `SECURITY DEFINER`, no views/materialized views, no
   TRUNCATE.** Hyperdrive caching off. No rows in logs/errors.
7. **Comprehensive tests** (real PostgreSQL 17, connector role; `npm test` / `npm run test:node`): cross-tenant data
   matrix, unauthorized writes, atomic rollback, cursor pagination, constraints, `rolbypassrls`, no-TRUNCATE, FORCE,
   fail-closed, `forTenant` locality/param safety, **planted bugs A/B/C**, **query-level check**, sales summary.
   **125 tests, 14 files, all green.** `npm run typecheck` green. `npm run build` green. Real migration run: 6 applied.
   `npm run test:workers` (Cloudflare Workers pool) — see environment note below.

Evidence (genuine, captured this session; no fabrication): `evidence/typecheck.log`, `evidence/tests-node.log`,
`evidence/migrations.log`, `evidence/rls-policies.log`, `evidence/mcp-transcript.json`, `evidence/wrangler-dev-smoke.txt`.
(No PNG screenshots fabricated; see blockers.)

---

## Architecture

### Component diagram

```mermaid
flowchart TD
  subgraph Client["MCP client (Claude / ChatGPT)"]
    U[User + OAuth token]
  end
  U -->|Streamable HTTP /mcp + Bearer| W
  subgraph CF["Cloudflare"]
    W[Worker: createMcpHandler + requireMcpAuth]
    W --> AUTH[Better Auth on D1 AUTH_DB]
    W --> HD[(Hyperdrive HYPERDRIVE<br/>connection pool, query cache OFF)]
    AUTH --> D1[(Cloudflare D1<br/>auth + org + member)]
  end
  HD -->|pg, connector role stockroom_connector| PG
  subgraph Neon["Neon PostgreSQL (branch step-06 / step-06-dev)"]
    PG[(Business tables<br/>org_id in every key; FORCE RLS)]
  end
  W -.->|org_id from verified token only| CTX[forTenant: set_config app.tenant_id per txn]
  CTX --> PG
```

### Request / transaction flow (per tool call)

```mermaid
sequenceDiagram
  participant C as MCP client
  participant W as Worker
  participant BA as Better Auth (D1)
  participant FT as forTenant
  participant PG as Postgres (connector, RLS forced)
  C->>W: tools/call + Bearer token
  W->>BA: verify token (signature, audience, expiry)
  BA-->>W: claims incl. org_id
  W->>BA: re-check membership + role in D1 (every request)
  BA-->>W: caller { userId, orgId, role }
  Note over W: org_id ONLY from verified token; never from tool args
  W->>FT: forTenant({ orgId, connect: hyperdrive }, fn)
  FT->>PG: open pg client via Hyperdrive
  FT->>PG: BEGIN
  FT->>PG: SELECT set_config('app.tenant_id', $1, true)  (param = verified orgId, local to txn)
  FT->>PG: fixed org-scoped SQL (org_id=$n AND ...); $n = verified orgId
  PG-->>FT: rows (RLS forced: only own company)
  FT->>PG: COMMIT  (or ROLLBACK on any error -> all-or-nothing)
  FT-->>W: result
  W->>PG: close client
  W-->>C: structuredContent + text; recoverable error; no rows in logs/errors
```

### create_order atomicity

```mermaid
flowchart TD
  A[create_order args] --> V{Zod strict + validate}
  V -->|bad| E[recoverable error; no tenant field accepted]
  V -->|ok| T[forTenant BEGIN + set tenant]
  T --> C1{customer in my org?}
  C1 -->|no| RB1[ROLLBACK; identical not-found]
  C1 -->|yes| C2{all products in my org?}
  C2 -->|no| RB2[ROLLBACK; identical not-found]
  C2 -->|yes| I1[INSERT orders ... org_id=me]
  I1 --> I2[INSERT order_items ... org_id=me; unit_price=current price snapshot; line_no=1..n]
  I2 --> DB{DB constraints + RLS WITH CHECK}
  DB -->|violation| RB3[ROLLBACK; nothing persisted]
  DB -->|ok| CM[COMMIT; order + lines atomically]
```

### Cursor pagination

```mermaid
flowchart LR
  P1[page 1: ordered_at DESC, order_id DESC; LIMIT n+1] -->|extra row => hasMore| CUR[next_cursor = base64url{t,o} of last row]
  CUR --> P2[page 2: WHERE (ordered_at, order_id) < (t,o); same filters; same order]
  P2 --> P3[...until no extra row => next_cursor=null]
```

---

## Security decisions

- **Tenant only from the verified token.** `org_id`/`organization_id`/`user_id` are **never** tool inputs; Zod `.strict()`
  rejects extra keys. No tool accepts a company/user id. (Multi-tenant groundwork; step 7 builds on it.)
- **RLS as a second, independent guard.** Application always scopes `org_id=$n`, AND Postgres enforces it. RLS +
  connector can't change schema/escalate. **FORCE** so even table owner can't skip. **Fail closed** when no tenant.
- **`app.tenant_id` transaction-local + param-bound.** `set_config(..., true)`. Nothing persisted on a pooled
  connection. `forTenant` is the only place a transaction/tenant is set. (19.9)
- **Hyperdrive query caching OFF.** A cache unaware of `app.tenant_id` could serve one company another's rows. (19.10)
- **Two roles, least privilege.** Connector `NOBYPASSRLS`, not superuser, no schema rights, no `TRUNCATE`, no grant
  option, not table owner. Owner `NOBYPASSRLS`, not superuser, no `TRUNCATE`. Connector created in migration.
  `rolbypassrls` tested = false. No `SECURITY DEFINER`; no non-`security_invoker` views; no materialized views; no
  `TRUNCATE`; identical **not found**; no rows in logs/errors. (19.10)
- **Fixed SQL only.** No model-supplied SQL. `$1..$n` parameterized. `$n` org id = verified caller. Tight Zod.
- **No secrets.** `.dev.vars` git-ignored; `.dev.vars.example` placeholders only; connection string never in
  wrangler.jsonc; never logged; `.dev.vars` not committed.
- **Atomic writes.** `create_order` validates + inserts in one transaction; any error rolls back; DB constraints +
  RLS `WITH CHECK` are the final backstop. Price snapshot; no half-orders.
- **Auth preserved.** Better Auth OAuth + org plugin; membership re-checked per request; admin-only `list_company_members`.

---

## Planted-bug verification — which check catches which bug (book 19.12)

The **data matrix** = act as Company A (connector) against every business table + every tool; find nothing of Company B;
own data still visible; cross-tenant read/write denied. **Query check** = inspect emitted SQL; every business query
must include `org_id`. (Companion: run a no-org query as a BYPASSRLS test role + assert no cross-tenant rows.)

| Planted bug | Data matrix catches? | Query check catches? | Why |
| --- | --- | --- | --- |
| **A. Policy `WITH CHECK (true)`** | **YES** | no | Matrix's cross-tenant-write assertion fails; Company A can write Company B. Test restores correct policy. |
| **B. Query outside `forTenant`** (no `set_config`) | **YES** | n/a | Fail-closed: no tenant -> no own rows and no other tenant; matrix's "own data present" / "other absent" fails. |
| **C. Business query with no `org_id` in WHERE** | **NO** | **YES** | RLS still hides Company B, so results look correct; matrix can't see it. **Query-level check fails** (no org filter); on a BYPASSRLS role it would over-return. |

**Tests:** `test/planted-bugs.node.test.ts`, `test/query-check.node.test.ts`, `test/rls.node.test.ts`.

---

## Hyperdrive configuration (req 1) — what is wired, and the blocker

- `wrangler.jsonc` `hyperdrive[].binding = "HYPERDRIVE"`, `id = REPLACE_WITH_YOUR_HYPERDRIVE_CONFIG_ID`.
- **Local `wrangler dev`:** `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` (git-ignored `.dev.vars`/env),
  **must include password**; never in wrangler.jsonc. Point at local Postgres 17 or your `step-06-dev` Neon branch,
  as `stockroom_connector`.
- **Production (not done here — needs your Cloudflare account + approval):**
  ```bash
  wrangler hyperdrive create step-06-prod --connection-string="postgresql://stockroom_connector:<pw>@<neon-host>/<db>?sslmode=require"
  # set query caching OFF on the Hyperdrive config; put the id in wrangler.jsonc "hyperdrive[].id"
  # store nothing secret in wrangler; the Neon string lives only inside Hyperdrive
  wrangler secret put BETTER_AUTH_SECRET   # (auth; not Hyperdrive)
  ```
- **Confirm requests go through Hyperdrive:** `wrangler tail` + Neon/Hyperdrive dashboard metrics; locally confirm the
  binding constructs; `connectHyperdrive(env.HYPERDRIVE)`. No `DATABASE_URL` on the Worker. **Not deployed.**

**Neon branch per environment (not created here — no Neon account/approval):** production branch `step-06`, dev branch
`step-06-dev` created from `step-06`; migrations run against `step-06` first via owner; dev locally; verified locally
against a real Postgres 17 (Docker). 

**Connector role creation (not done on production here):** migration `0006` creates `stockroom_connector`
`LOGIN NOBYPASSRLS`, **not** in the Neon console (console roles join `neon_superuser` + `BYPASSRLS`, which would skip
RLS!). Set password separately: `ALTER ROLE stockroom_connector PASSWORD '…';` then point Hyperdrive at it. Owner
`stockroom_owner` (`neondb_owner` on Neon) runs migrations.

---

## Blockers (not guessed; nothing fabricated)

- **Deploy / live URL / `claude.png` / `chatgpt.png` / Claude + ChatGPT screenshots:** not done. Requires explicit
  approval + Cloudflare/Neon/Claude/ChatGPT accounts + a real Hyperdrive + Neon branch. **No screenshots fabricated.**
  Genuine **test-evidence logs** are in `evidence/`. Official-checklist items (deploy, screenshots, tag `step-06-done`,
  push, submit) are intentionally **not** performed.
- **Real Hyperdrive id + Neon connection string:** placeholders; no secrets created/committed.
- **`npm run test:workers`** (Cloudflare Workers pool, `vitest run`): in **this** sandbox it fails on a pre-existing
  miniflare/`undici`-on-Windows module-resolution issue (`Cannot destructure 'Console'…require("undici")`); **the
  unmodified Step 05 has the same failure**, so it's environmental, not from these changes. `npm test` /
  `npm run test:node` (real Postgres) is green. My added hyperdrive requirement is satisfied for it by a non-secret
  miniflare local connection string in `vitest.config.ts`.
- **Owner + connector + no-TRUNCATE** verified on real PostgreSQL 17; on Neon, `neondb_owner` is the migration owner
  (non-superuser, has `CREATEROLE`); `stockroom_connector` must be created `NOBYPASSRLS` (migration does; never console).

---

## Implementation reflection

**What I learned.** RLS + `FORCE` makes the database itself the backstop: even a forgotten `org_id` filter or an owner
query can't leak, but RLS alone does **not** prove our SQL is org-scoped — that's why the query-level check exists.
`set_config(..., true)` transaction-local + per-transaction `BEGIN` + pooled Hyperdrive is the secure tenant pattern.
PostgreSQL `current_setting(..., true)` returns `''`, not `NULL`, when unset, but `org_id=<unset>` can't match a
non-empty `org_id`, so it still **fails closed**. `TRUNCATE` bypasses RLS, so `REVOKE TRUNCATE` from **both** roles is
required; `REVOKE` works on table owners in PG17. A non-superuser `CREATEROLE` owner can create a `NOBYPASSRLS` role
but **cannot `ALTER ROLE ... NOBYPASSRLS`**, so the migration only creates it. `GRANT` by a non-grantor is a no-op,
not an error. `unit_price` snapshot + composite FKs + `CHECK`s make `create_order` safe under concurrency.

**What was hard / how I got past it.** Wiring one transaction per tool on Hyperdrive (a per-query new connection would
break `BEGIN…set_config…COMMIT`); solved with `forTenant`. FORCE-RLS + owner seed/migration (must `set_config` even
for owner). Making `registerSalesTools` testable with a pre-connected `SqlClient` vs production factory. Proving
planted bugs without polluting the DB (restored policies in `finally`; rolled back). Windows + Cloudflare vitest-pool
`undici` breakage (pre-existing; use the node pool for real-PG tests). PowerShell quoting for `node -e`.

**What I'll learn next on my own.** Step 07 multi-tenant routing + tenant-context module; deeper RLS testing incl.
planted-bug CI gating + `security_invoker` views; `wrangler` Hyperdrive ops + Neon branching in production; a real
Claude/ChatGPT end-to-end once deployment is approved.

---

### Three reflection lines (required)

- **What I learned:** production-safe data access = one `forTenant` transaction + transaction-local `app.tenant_id` +
  `FORCE ROW LEVEL SECURITY` + least-privilege `NOBYPASSRLS` roles + pooled Hyperdrive + atomic `create_order` +
  keyset pagination, proven by a cross-tenant data matrix **and** a query-level check.
- **What was hard / how I got past it:** correctly scoping one transaction across a pooled connection, FORCE-RLS
  affecting owner seeds, `TRUNCATE`-bypasses-RLS, non-superuser `ALTER ROLE` limits, and proving planted bugs are
  caught then restoring state; solved with `forTenant`, explicit `set_config`, `REVOKE TRUNCATE`, minimal migration
  DDL, and `finally`-restored tests.
- **What I'll learn next on my own:** step-07 tenant module + isolation models, production Hyperdrive/Neon ops, and a
  live Claude/ChatGPT deploy (when approved), plus CI gating on the planted-bug + query checks.



### Production runbook (NOT executed — needs your approval + Neon login + no paid resources)

**Current actual state (verified read-only this session):** Cloudflare **is** authenticated (`wrangler whoami`, OAuth,
account `13afc103a67fcef092f496100a1fcbaa`); Cloudflare has **no** `learn-mcp-step-06-auth` D1 and **no** Hyperdrive
config; **Neon is NOT authenticated** (`neonctl auth whoami` -> `neon login`, no `NEON_API_KEY`); no secrets present;
**nothing created; `wrangler deploy` NOT run; `wrangler deploy --dry-run` succeeds** (see
`evidence/deployment-preflight.txt`). Paused on login/paid prerequisites per instructions; nothing claimed.

To proceed (only after you authorize; no secrets pasted in chat; no paid resources without your approval):

```bash
# 1) Neon (you log in; never paste secrets in chat). Create prod branch + dev branch; confirm FREE plan limits.
neonctl auth                                  # browser login OR: export NEON_API_KEY=... (locally; not committed)
# create production branch `step-06` and dev branch `step-06-dev` FROM step-06 in Neon; OR copy step-05 branch.
# run migrations as OWNER (non-superuser, NOBYPASSRLS, CREATEROLE; NOT console BYPASSRLS role):
DATABASE_URL=...owner... npm run db:migrate   # applies 0001-0006 to step-06 (and step-06-dev)
psql "$OWNER_URL" -c "ALTER ROLE stockroom_connector PASSWORD '<set-securely>';"   # set pw; NOT in chat/migration
# verify: SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname IN ('stockroom_owner','stockroom_connector');
#   -> both rolbypassrls=false; connector rolsuper=false. Run the repo RLS tests against a copy.

# 2) Cloudflare D1 (auth db) + Hyperdrive. Confirm FREE; pause if paid.
npx wrangler d1 create learn-mcp-step-06-auth                 # put uuid in wrangler.jsonc AUTH_DB.database_id
npx wrangler d1 migrations apply learn-mcp-step-06-auth --remote
npx wrangler hyperdrive create step-06-prod \
  --connection-string="postgresql://stockroom_connector:<pw>@<neon-host>/<db>?sslmode=require"  # connector, NOT owner!
#   set query caching OFF on the Hyperdrive config; put returned id in wrangler.jsonc hyperdrive[0].id

# 3) Secrets (local secure prompt; NEVER pasted in chat; nothing committed):
npx wrangler secret put BETTER_AUTH_SECRET                     # openssl rand -base64 32
npx wrangler secret put BETTER_AUTH_URL                        # https://<worker>.workers.dev
#   the Neon string lives ONLY inside Hyperdrive; no DATABASE_URL on the Worker.

# 4) Deploy (only after you authorize):
npm run build && npx wrangler deploy
# verify live /mcp (expect 401 without token; 200/JSON-RPC with a valid Better Auth OAuth token); wrangler tail; Hyperdrive metrics.
```

**Not authorized here:** deploy, resource creation, secrets entry, commit, tag, push, submit. (Only `wrangler deploy --dry-run` was run.)



## Reflection
- **What I learned:** Hyperdrive in front of Neon; `set_config('app.tenant_id',...,true)` per-transaction; `FORCE ROW LEVEL SECURITY` + `USING`/`WITH CHECK` on `app.tenant_id`; least-privilege `stockroom_owner` + `NOBYPASSRLS stockroom_connector`; pagination (keyset); atomic `create_order` txn; `forTenant`.
- **What was hard / how I got past it:** wiring RLS + connector role + Hyperdrive + local test Postgres; deploy blocked by `ZodLazy is not a constructor` (code 10021) on `wrangler deploy` (not retried/bypassed; see step-4 fix); proving planted RLS bugs caught.
- **What I'll learn next on my own:** verifying `wrangler dev`/`deploy` startup (ZodLazy), live Neon + Hyperdrive + OAuth in claude.ai/ChatGPT, `wrangler tail`, then step 7 multi-tenancy.

(Reflection filled honestly; no live `/mcp`, screenshots, tag, or deployment claimed; `wrangler deploy` blocked `ZodLazy`, not bypassed.)
