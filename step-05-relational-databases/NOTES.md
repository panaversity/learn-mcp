# Step 05: Relational Databases and Normal Forms with Neon

Live `/mcp` URL: `https://learn-mcp-step-05.taha12ok-mcp.workers.dev/mcp`

Date: 28 November 2026

## What this step adds

- A real business database on **Neon Postgres** (`@neondatabase/serverless` over HTTP, which works on Cloudflare Workers). D1 still holds auth data only.
- `db/migrations/0001_flat_sales.sql` loads a year of Stockroom sales exactly as customers send it: a flat spreadsheet in `staging.flat_sales`.
- `db/migrations/0002_sales_3nf.sql` creates the normalized design and loads the same year into it: `customers`, `categories`, `products`, `orders`, `order_items`.
- Three read-only tools, each scoped to the signed-in user's company: `describe_schema`, `answer_business_question`, `compare_designs`.
- One admin-only setup tool, `seed_my_company_data`, which copies the demo year into your own company so your signed-in account has data to ask about.
- The KV notes tools and the `NOTES` binding are gone: business data belongs in the database, not in KV.

## The design, one normal form at a time

The spreadsheet (`staging.flat_sales`) repeats every fact on every order line:

| order_id | customer_name | customer_city | products | category | unit_price | quantity |
| --- | --- | --- | --- | --- | --- | --- |
| O1001 | Karachi Foods | Karachi | Cordless Drill | Tools | 85.00 | 2 |
| O1004 | Lahore Mart | Lahore | Wireless Mouse, USB-C Hub | Electronics | 42.00 | 1 |
| O1006 | Karachi Foods | Karachi, Sindh | USB-C Hub | Electronics | 42.00 | 3 |

**1NF: one value per cell.** `O1004` puts two products in one `products` cell, so the single `unit_price` and `quantity` on that row cannot say which product they belong to. In the normalized design each product on an order is its own `order_items` row, keyed by `(org_id, order_id, line_no)`. That is why the spreadsheet's revenue (2666.00) and the normalized revenue (3127.00) differ: a two-product cell was charged once.

**2NF: every fact depends on the whole key.** An order line's key is `(org_id, order_id, line_no)`. The product's *name*, *category* and *list price* do not depend on the line — they depend on the product — so they move to `products` (and `categories`), and the line keeps only `product_id`, `quantity` and the `unit_price` charged. Nothing hangs off a part of the key.

**3NF: no fact depends on another non-key column.** The customer's city is a fact about the customer, not about the order, so it moves out of the order rows into `customers`. In the spreadsheet, Karachi Foods appears as both `Karachi` and `Karachi, Sindh`, so grouping by name-and-city invents a sixth customer. In `customers` the city is stored once (`Karachi`), so the same customer cannot have two addresses.

**The copy we keep on purpose.** `order_items.unit_price` deliberately breaks 3NF: it is a copy of the catalogue price at the time of sale. A repricing must never rewrite an old invoice. `products.list_price` is the price we charge *today*; the historic price lives on the line.

### ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers ||--o{ orders : "places"
    orders ||--o{ order_items : "contains"
    products ||--o{ order_items : "sold as"

    customers {
        text org_id PK
        text customer_id PK
        text name
        text email UK
        text city
    }
    categories {
        text org_id PK
        text category_id PK
        text name UK
    }
    products {
        text org_id PK
        text product_id PK
        text name UK
        text category_id FK
        numeric list_price
    }
    orders {
        text org_id PK
        text order_id PK
        date order_date
        text customer_id FK
    }
    order_items {
        text org_id PK
        text order_id PK
        integer line_no PK
        text product_id FK
        integer quantity
        numeric unit_price "copy on purpose"
    }
```

Every primary key starts with `org_id`, and every foreign key carries `org_id` too (`foreign key (org_id, customer_id) references customers (org_id, customer_id)`), so no row can point at another company's row.

## Tools and why they are safe

- **`describe_schema`** reads `pg_catalog` (`pg_class`, `pg_attribute`, `pg_constraint`) and returns tables, columns, types and keys, plus a short explanation of the normal form each table is in.
- **`answer_business_question`** offers ten named questions (`monthly_revenue`, `top_products`, `top_customers`, `revenue_by_category`, `average_order_value`, `orders_by_city`, `best_month`, `repeat_customers`, `slow_movers`, `revenue_by_quarter`). Each is a fixed, parameterized query with `$1 = org_id` (always from the verified token) and `$2 = limit` where ranking is involved.
- **`compare_designs`** measures the same company's year twice — flat spreadsheet vs normalized tables — and reports the anomalies: 6 customers stored as 7 name-and-city spellings, 8 multi-product cells, 1 product with two prices, and the revenue gap.
- **`seed_my_company_data`** copies the demo year (and the flat rows it came from) into the caller's company. Idempotent, admin-only.

No tool ever accepts SQL, a table name, a company id or a user id. `npm run typecheck` and the test suite both assert that every company-scoped query filters on `org_id = $1`.

## How I ran it

```bash
# 1. Neon console: create a project (region Singapore), then a branch `step-05`
#    and a dev branch from it. Copy the POOLED connection string.
# 2. Put it in .dev.vars (never committed), then create this step's auth database:
npx wrangler d1 create learn-mcp-step-05-auth   # paste database_id into wrangler.jsonc
npm install
npm run db:migrate        # applies db/migrations/*.sql to the step-05 branch
npm run db:migrate:local  # local D1 for auth, for `wrangler dev`
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put NEON_DATABASE_URL
npm run deploy
```

Then in Claude or ChatGPT: connect `https://learn-mcp-step-05.taha12ok-mcp.workers.dev/mcp`, sign in, create the account (first visit), approve access, and run `seed_my_company_data` once so your company has sales.

## How I tested it

- `npx tsc --noEmit` — clean.
- `npm test` — 18 tests: the 401 challenge and discovery documents, the D1 auth schema, per-user role checks, the fixed-SQL guarantees (every company query binds `$1`, no query built from parameters), the ten-question catalogue, the seed's direction (`$1` = caller, `$2` = demo), and the registered tool list.
- The two Neon migrations and all ten questions were executed against this step's real Neon branch: migrations apply cleanly in order, every question returns rows (12 months, top products, top customers, categories, average order value, cities, best month, repeat customers, 2 slow movers, 4 quarters), `describe_schema` finds 35 columns and 18 constraints, and the seed copies the demo year under a second company id (26 orders, 34 lines) without error.
- Manual client test: see `claude.png` and `chatgpt.png`.

## Prompts that work in both clients

1. "Explain the sales schema: which tables exist, what each key is, and which normal form each table is in."
2. "What was our monthly revenue?" / "Which products earn the most?" / "Who are our best customers?"
3. "Why did the old spreadsheet show Karachi Foods with two different cities? Compare the spreadsheet design with the normalized one and show me what it got wrong."

## Decisions worth remembering

- **Neon over D1 for business data:** D1 stays for auth only, because business data needs joins, constraints, transactions and (from step 06) row-level security.
- **`@neondatabase/serverless` over a TCP driver:** Workers have no long-lived TCP connections, so the HTTP driver is the portable choice. The connection string is a Worker secret.
- **One Neon branch per step:** this step's migrations must never break the earlier steps that are still being graded.
- **Migrations in `db/migrations/`, applied by `scripts/migrate.mjs`:** numbered SQL files, recorded in `schema_migrations`, so each one runs once, in order.
