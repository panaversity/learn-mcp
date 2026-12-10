https://learn-mcp-step-05.faqehanoor022.workers.dev/mcp

# Step 05 — Relational databases and normal forms

**Live `/mcp` URL:** `https://learn-mcp-step-05.faqehanoor022.workers.dev/mcp`
**Worker:** `learn-mcp-step-05` (Cloudflare Workers)
**Server:** `stockroom-inventory-step-05` v`0.0.0`
**Auth database:** Cloudflare D1 `learn-mcp-step-05-auth` (`AUTH_DB`), migrations `0001`–`0002`
**Business database:** Neon Postgres, branch `step-05`, migrations `db/migrations/0001`–`0005`

## What this step adds

Step 05 moves the business data out of Workers KV and into a relational Neon Postgres database, then exposes it through read-only MCP tools.

- KV could only store and fetch whole notes by key. It could not answer a question such as "which customer bought the most oil?", because that needs to search inside the data. SQL can.
- The data is modelled through 1NF, 2NF and 3NF so each fact is stored once, and the schema uses composite keys that carry `org_id` everywhere.
- The Step 04 KV notes are removed, the auth database and sign-in flow are kept, and `list_company_members` is retained.
- The model never writes SQL. It chooses one of a fixed set of read-only tools, and the server runs parameterized, company-scoped SQL.

## 1NF (First Normal Form)

**Rule:** each cell holds one value, no repeating groups, one row per fact.

- `staging.flat_sales` (`0001`) is the messy-spreadsheet table shape, deliberately not 1NF-clean: it has no primary key, one row per order line, and repeats `customer_*`, `product_*`, `category`, `product_price` and `unit_price` on every row. The migration creates it empty and `0005` seeds two `org-demo` rows.
- `order_items_1nf` (`0002`) is the 1NF intermediate shape: one value per cell and no repeating groups, with `CHECK (quantity > 0)` and `PRIMARY KEY (org_id, order_id, line_no)`. The migration creates it empty; it is a teaching shape, not used by any tool.

## 2NF (Second Normal Form)

**Rule:** with a composite key, every non-key column must depend on the whole key, not part of it.

- In `order_items_1nf`, `customer_name`, `customer_email` and `customer_city` depend on `order_id`, not on `line_no`, and `product_name`, `category` and `product_price` depend on the product, not on `(order_id, line_no)`.
- `0003` moves those facts into their own tables:
  - `customers(org_id, customer_id, name, email, city)` with `UNIQUE(org_id, email)`
  - `categories(org_id, category_id, name)` with `UNIQUE(org_id, name)`
  - `products(org_id, product_id, name, category_id, unit_price)` with `UNIQUE(org_id, name)`, `CHECK(unit_price >= 0)` and `FK(org_id, category_id) -> categories`
- `order_items` keeps only line facts, keyed on the whole `(org_id, order_id, line_no)`.

## 3NF (Third Normal Form)

**Rule:** no non-key column depends on another non-key column; each fact is stored once, in the table it describes.

- Customer name, email and city live only in `customers`. Product name and list price live only in `products`, and category names only in `categories`. No transitive dependencies.
- **`order_items.unit_price` is a deliberate copy** of the price charged on the sale. It intentionally breaks 3NF so history does not change when `products.unit_price` (today's list price) changes. Revenue is `quantity * order_items.unit_price`.
- **Tenant `org_id`:** every normalized table has `org_id NOT NULL`, `org_id` in every primary key, and `org_id` in every foreign key, so no row can reference another company's row. `org_id` comes from the verified token (Step 04) and is re-checked against the member record on each request; it is never a tool argument.

## Migrations

- `db/migrations/0001_staging_flat_sales.sql` — `staging.flat_sales` (empty).
- `db/migrations/0002_1nf_order_items.sql` — 1NF `order_items_1nf` (empty, teaching shape only).
- `db/migrations/0003_2nf_customers_products.sql` — `customers`, `categories`, `products`.
- `db/migrations/0004_3nf_orders_order_items.sql` — `orders`, `order_items`, indexes.
- `db/migrations/0005_seed_demo.sql` — disposable `org-demo` seed and two staging rows.
- `db/migrate.mjs` (`npm run db:migrate`) applies the files once each, records them in `schema_migrations`, wraps each file in `BEGIN`/`COMMIT`/`ROLLBACK`, and never prints the connection string or query parameters.

`staging.flat_sales` has no unique constraint, so its `ON CONFLICT DO NOTHING` has no conflict target. Re-running that insert could duplicate rows; only-once application is enforced by `schema_migrations`, not by the conflict clause. The normalized tables have primary keys, so the clause works there.

## Mermaid ER diagram (3NF, `org_id` in every key and foreign key)

```mermaid
erDiagram
  CUSTOMERS ||--o{ ORDERS : places
  CATEGORIES ||--o{ PRODUCTS : contains
  PRODUCTS ||--o{ ORDER_ITEMS : sold
  ORDERS ||--|{ ORDER_ITEMS : has

  CUSTOMERS {
    text org_id PK
    text customer_id PK
    text name
    text email UK
    text city
  }
  CATEGORIES {
    text org_id PK
    text category_id PK
    text name UK
  }
  PRODUCTS {
    text org_id PK
    text product_id PK
    text name UK
    text category_id FK
    numeric unit_price
  }
  ORDERS {
    text org_id PK
    text order_id PK
    text customer_id FK
    timestamptz ordered_at
  }
  ORDER_ITEMS {
    text org_id PK
    text order_id PK,FK
    int line_no PK
    text product_id FK
    int quantity
    numeric unit_price "sale-price snapshot, intentional copy"
  }
```

`staging.flat_sales` and `order_items_1nf` are pre-3NF working tables and are not part of the 3NF diagram.

## Read-only MCP tools

- `describe_schema` — lists the tables, columns, keys and relationships the model is allowed to see.
- `answer_business_question` — ten fixed, parameterized, company-scoped questions: `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `repeat_customers`, `lapsed_customers`, `unsold_products`, `price_changes`. `from` and `to` are optional strict `YYYY-MM-DD` calendar dates, bound as `$2::date` and `$3::date`.
- `compare_designs` — compares the flat staging shape with the normalized design for customer details (`customer_details` is the only comparison), scoped to the caller's company with a fixed `LIMIT 25`.
- `list_company_members` — retained from Step 04; admin-only, and re-checks the admin role against D1 immediately before reading.

All tools are annotated `readOnlyHint: true`, take no company or user ID, run fixed parameterized SQL scoped `WHERE org_id = $1`, and use `withCompanyDb` with `BEGIN READ ONLY`. The `pg` client has an `error` listener and a `redact()` helper; connection strings, query text and parameters are never logged.

## Verification

**Local checks (rerun for this write-up)**

- `npm test` (Cloudflare Workers runtime) → **24/24 passed**, 4 files.
- `npm run test:node` → **114 passed, 25 skipped**, 4 files passed and 2 skipped.
- `npm run typecheck` (`wrangler types && tsc`) → **passed**.
- `npm run build` → passed in `evidence/local-final-build.log`.

**Fresh migration run**

- The Neon free plan is at its branch limit, so a new branch could not be created. Instead the disposable branch `step-05-test-20261206.` was wiped (all tables in `public` and `staging` dropped) and `0001`–`0005` were applied from scratch.
- Result: `0001` to `0005` applied, eight tables created, all composite primary keys and foreign keys present, seed counts `customers=1`, `categories=2`, `products=2`, `orders=1`, `order_items=2`, `flat_sales=2`.
- The full command and output are recorded in `evidence/fresh-branch-migration-check.md`. No connection string is included.

**Live checks** against `https://learn-mcp-step-05.faqehanoor022.workers.dev`

- `GET /mcp` → **401** with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`.
- `/.well-known/oauth-protected-resource` → **200**.
- `/.well-known/oauth-authorization-server/api/auth` → **200**.
- `/api/auth/jwks` → **200**.
- `/sign-in`, `/select-company`, `/consent` → **200** HTML.

**Clients and screenshots**

- Works in **Claude**: the model explains the schema and answers a business question.
- Works in **ChatGPT** as a custom MCP server: the same schema explanation and business answer.
- `claude.png` and `chatgpt.png` are committed in this step's folder and verified; they show the schema explanation and a business answer. Extra captures `claude.jpeg` and `chatgpt1.jpeg` are committed too, with private content cropped.

**Secrets:** the repository contains `.dev.vars.example` placeholders only. The real Neon connection string, `BETTER_AUTH_SECRET` and other values live in the untracked local `.dev.vars` or in Wrangler secrets, never in tracked files. No connection string, password or token is committed.

## Submission checklist

- [x] Fork synced with the bootcamp repo
- [x] All Step 05 code is in `step-05-relational-databases/` and pushed to my fork
- [x] No secrets are committed (`.dev.vars.example` only, and no Neon connection string)
- [x] Deployed to my own Cloudflare account and the `/mcp` URL works
- [x] The migrations run cleanly from an empty schema on a Neon branch (recorded in `evidence/fresh-branch-migration-check.md`)
- [x] `NOTES.md` has the 1NF, 2NF and 3NF walkthrough and the ER diagram
- [x] Works in claude.ai / Claude Desktop
- [x] Works in ChatGPT as a custom MCP server
- [x] `claude.png` and `chatgpt.png` are committed, verified, and show the schema explanation and a business answer
- [x] `NOTES.md` starts with this step's live `/mcp` URL
- [x] Reflection at the end of `NOTES.md`, in my own words: what I learned, what was hard and how I got past it, and what I will learn next on my own
- [x] Tagged `step-05-done-v2` and pushed
- [ ] Submitted through the submission form once, after the final step (my action, outside this repo)

## Reflection

**Learned:** Database normalization removes update, insert and delete anomalies by storing each fact once. 1NF makes cells atomic, 2NF removes partial dependencies on part of a composite key, and 3NF removes dependencies between non-key columns. Carrying `org_id` in every primary and foreign key enforces tenant isolation at the schema level, and fixed parameterized SQL gives the model safe read-only access without letting it write queries.

**Hard:** Deciding when to break 3NF on purpose was confusing: `order_items.unit_price` looked redundant until I saw that it records the price charged at the time of sale, not the product's current list price, so revenue stays correct after a price change. I also had to work through `pg` client setup so a dropped connection is logged instead of crashing the Worker.

**Next on my own:** Step 06 covers Hyperdrive for connection pooling, write operations with real transactions, and row-level security. I want to understand how RLS policies interact with the `org_id` isolation already in the schema, and how Neon branching can test schema changes safely before they reach production.
