https://learn-mcp-step-06.faqehanoor022.workers.dev/mcp

# Step 06 - Production data tools: Hyperdrive, writes and row-level security

**Live `/mcp` URL:** `https://learn-mcp-step-06.faqehanoor022.workers.dev/mcp`
**Worker:** `learn-mcp-step-06` (Cloudflare Workers), current version `9b1adfb9-1d4e-441e-8d71-44f3d079d0c7`
**Server:** `stockroom-inventory-step-06` v`0.0.0`
**Auth database:** Cloudflare D1 `learn-mcp-step-06-auth` (`AUTH_DB`), migrations `0001`-`0002`
**Business database:** Neon Postgres, branch `step-06` (dev branch `step-06-dev`), migrations `db/migrations/0001`-`0007`
**Hyperdrive:** `HYPERDRIVE` = `09b899ade376469896224199c32c14e7`, query caching **off**

## What this step adds

Step 05 read business data straight from Neon. Step 06 makes that connection production-shaped:

- **Cloudflare Hyperdrive** pools and reuses connections to Neon, so each tool call does not pay for a
  fresh TLS handshake. The Worker holds **no connection string**; the Neon URL lives inside the Hyperdrive
  config. Query caching is off, because a cache that cannot see `app.tenant_id` could hand one company
  another company's rows.
- **One transaction per tool call** through `forTenant(ctx, fn)`: it opens a connection, `BEGIN`, sets
  `app.tenant_id` with `set_config(..., $1, true)` (transaction-local and parameter-bound), runs the fixed
  org-scoped SQL, then `COMMIT` or `ROLLBACK`.
- **Row-level security on every business table**: `ENABLE` + `FORCE`, `FOR ALL`, `USING` and `WITH CHECK`
  on `org_id = current_setting('app.tenant_id', true)`, so it fails closed when no tenant is set - even for
  the table owner.
- **Two least-privilege database roles.** `stockroom_owner` owns the schema and runs migrations;
  `stockroom_connector` is what Hyperdrive uses. Both are `NOSUPERUSER` and `NOBYPASSRLS`, neither has
  `TRUNCATE` (which would bypass RLS), and `0007` removes the default privileges that would otherwise
  give the connector rights on tables created later.
- **Write tools.** `create_order` validates the customer and products inside the caller's company and
  inserts the order plus its lines in one all-or-nothing transaction, copying today's `unit_price` as the
  price snapshot. `list_orders` adds keyset cursor pagination, and `get_sales_summary` adds grouped totals.
- **The OAuth frontend pages** (`/sign-in`, `/sign-up`, `/select-company`, `/consent`) are served by this Worker,
  so a person can create an account and actually complete the OAuth flow from Claude or ChatGPT.

### The OAuth pages were the real bug in this step

Step 05 served its own sign-in, company picker and consent pages from `src/auth/pages.ts`. When Step 06
was copied, that module was left behind and `src/index.ts` forwarded `/sign-in`, `/select-company` and
`/consent` straight to `auth.handler`. Better Auth has no HTML pages on those paths, so all three returned
an empty `404` on the live server - the tools worked, but a new person could never sign in.

The fix is the Step 05 pages module, copied into `src/auth/pages.ts` and wired in before the auth handler,
with `test/oauth-pages.node.test.ts` covering escaping, the signed `oauth_query` pass-through, the CSP
nonce and the renderers. I also added the **create-account page** (`/sign-up`, the same one the later steps
use), linked from the sign-in page and carrying the signed query, so a brand-new person can sign up and go
straight on to the company picker. Verified live: all four page paths return `200 text/html`, and a
throwaway sign-up created a user plus its personal company (the test account was deleted again, so the
database is left empty for the real account).

One deployment gotcha worth remembering: the Cloudflare Vite plugin writes `.wrangler/deploy/config.json`,
so `wrangler deploy` uploads the **built** bundle from `dist/`, not `src/`. My first deploy after this fix
uploaded the old bundle and the pages still 404'd; running `npm run build` first, then `wrangler deploy`,
fixed it.

## Deployment state (verified read-only, 2026-12-09)

- `GET /mcp` -> **401** with the protected-resource metadata; `/.well-known/oauth-protected-resource` and
  `/api/auth/.well-known/oauth-authorization-server` -> **200**.
- `/sign-in`, `/sign-up`, `/select-company`, `/consent` -> **200** `text/html` with a nonce-based CSP; the
  sign-in page links to `/sign-up`, and the sign-up form posts to `/api/auth/sign-up/email` (the personal
  company is created by the same hook that runs on first sign-in).
- Dynamic client registration is **403** by design (this server uses Client ID Metadata Documents). On
  2026-12-09 the ChatGPT connector completed the OAuth flow and called every tool
  (`evidence/client-test-chatgpt-2026-12-09.md`).

### Neon branch and roles (read-only audit with the owner connection)

Migrations `0001`-`0007` are applied on **both** `step-06` and `step-06-dev`; `0006` had been missing on
the dev branch and `0007` on both, and both were applied on 2026-12-09
(`evidence/migrations-0007-2026-12-09.txt`).

```
stockroom_owner      super=false bypassrls=false
stockroom_connector  super=false bypassrls=false
connector TRUNCATE grants: 0
default ACLs: no stockroom_connector entry (0007 revoked them)
```

| Table | RLS enabled | RLS forced | Policies |
| --- | --- | --- | --- |
| `public.categories` | yes | yes | 1 |
| `public.customers` | yes | yes | 1 |
| `public.products` | yes | yes | 1 |
| `public.orders` | yes | yes | 1 |
| `public.order_items` | yes | yes | 1 |
| `staging.flat_sales` | yes | yes | 1 |

`public.schema_migrations` and the teaching table `public.order_items_1nf` are not business tables and carry
no policy.

## Tests and evidence (2026-12-09)

- `npm test` (`vitest run --config vitest.node.config.ts`): **16 files, 151 tests, 0 failed, 0 skipped**
  against a disposable PostgreSQL 17 in Docker (`TEST_ADMIN_DATABASE_URL`). This is the earlier 127 plus
  the OAuth page tests (sign-in, sign-up, company picker and consent) and one test that every tool's
  text block repeats its data. Evidence: `evidence/tests-node-2026-12-09.txt`.
- `npm run typecheck` (`wrangler types && tsc`, strict): **passed**.
- `npm run build` (Vite + Cloudflare plugin): **passed**; `wrangler deploy`: **passed**.
- `npm run test:workers` (Cloudflare/Miniflare pool): **fails to start in this environment** on a
  Miniflare/`undici` Windows issue; unmodified Step 05 fails the same way, so it is environmental. The node
  pool above is the suite that proves the database behaviour.
- Earlier run kept for history: `evidence/tests-node-current.txt` (127 tests, 2026-12-06), plus
  `evidence/mcp-transcript.json` and `evidence/deployment-preflight.txt`.

## Architecture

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

### Request and transaction flow (per tool call)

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

### `create_order` atomicity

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

## Tools

| Tool | Kind | What it does |
| --- | --- | --- |
| `describe_schema` | read-only | Tables, columns, keys in the caller's company |
| `answer_business_question` | read-only | One of a fixed set of aggregation questions, parameterized |
| `compare_designs` | read-only | Compares the messier design with the normalized one |
| `list_company_members` | read-only | Members of the caller's company (admin only) |
| `list_orders` | read-only | Orders with filters, keyset cursor pagination, `limit` 1-100 |
| `get_sales_summary` | read-only | Totals by `month`, `product` or `customer`, optional date range |
| `create_order` | write | Atomic order + lines, price snapshot, no tenant argument |

No tool takes a company or user id. `org_id` comes from the verified token, and Zod `.strict()` rejects
extra keys.

Every success result repeats its data inside the text block (compact JSON) as well as in
`structuredContent`. The MCP guidance is a short text summary beside structured content, but ChatGPT's
connector shows the model only the text block and drops `structuredContent`, so a summary-only text made
`list_orders` look empty there (the model saw "2 order(s)" and no ids or cursor). Claude reads both. The
text now carries the full result, so paging and quoting work in either client.

## Security decisions

- **Tenant only from the verified token.** Membership and role are re-checked in D1 on every request, so a
  removed member loses access on the next call.
- **RLS as an independent second guard.** The application always scopes `org_id = $n`, and Postgres enforces
  it too. `FORCE` means even the owner cannot skip it, and an unset tenant matches no row.
- **Transaction-local tenant.** `set_config(..., true)` is reset at `COMMIT`, so nothing leaks through a
  pooled connection.
- **Least privilege.** The connector cannot change schema, cannot `TRUNCATE`, has no grant option, does not
  own tables and is `NOBYPASSRLS`. `0007` closes the default-privilege gap for future tables.
- **No model-written SQL.** Every statement is fixed and parameterized; the only variable is the verified
  org id.
- **No secrets in the repo.** `.dev.vars.example` holds placeholders only; the Neon URL exists only inside
  Hyperdrive; nothing is logged.

## Planted-bug check (book 19.12)

The **data matrix** acts as Company A against every table and tool and asserts it never sees Company B,
still sees its own rows, and cannot write across tenants. The **query check** inspects the emitted SQL and
asserts every business query carries `org_id`.

| Planted bug | Data matrix catches? | Query check catches? | Why |
| --- | --- | --- | --- |
| A. Policy `WITH CHECK (true)` | **yes** | no | A cross-tenant write succeeds; the test restores the policy afterwards |
| B. Query outside `forTenant` (no `set_config`) | **yes** | n/a | Fail-closed: no tenant means no rows at all, so "own data present" fails |
| C. Business query without `org_id` in `WHERE` | **no** | **yes** | RLS still hides Company B, so results look right; only the SQL check notices |

Tests: `test/planted-bugs.node.test.ts`, `test/query-check.node.test.ts`, `test/rls.node.test.ts`.

## Hyperdrive configuration

- `wrangler.jsonc` binds `HYPERDRIVE` to config `09b899ade376469896224199c32c14e7` with query caching off.
- Locally, `wrangler dev` uses `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from the ignored
  `.dev.vars` (it must include the password) and points at a local Postgres or the `step-06-dev` branch.
- The Worker has no `DATABASE_URL` secret; only `db/migrate.mjs` (run by hand, with the owner URL) uses one,
  and that value is never committed.

## Still manual for this step

- The submission form (the learner's action).

Screenshots are committed in this folder: `claude.png`, `claude1.png`, `chatgpt.png`, `chatgpt1.png`,
`chatgpt2.png`, taken after connecting the deployed server to Claude and ChatGPT and running the
paging/summary/create-order prompt in each.

## Reflection

- **What I learned:** production-safe data access is one `forTenant` transaction per tool, a
  transaction-local `app.tenant_id`, forced row-level security with `USING` and `WITH CHECK`, and
  least-privilege `NOBYPASSRLS` roles behind pooled Hyperdrive with caching off - and it has to be proven
  two ways, with a cross-tenant data matrix **and** a query-level check, because RLS hides a missing
  `org_id` filter.
- **What was hard and how I got past it:** keeping one transaction across a pooled connection, FORCE RLS
  affecting owner-run seeds, `TRUNCATE` bypassing RLS, default privileges granting future tables, and
  proving planted bugs then restoring state. I also lost time to a silent deploy problem: the sign-in pages
  404'd because the module was never copied and because `wrangler deploy` uploaded a stale `dist/` bundle
  until I ran `npm run build` first.
- **What I will learn next on my own:** Step 07's tenant module and isolation models - making the tenant
  context and dedicated-database routing explicit, then gating the planted-bug and query checks in CI.
