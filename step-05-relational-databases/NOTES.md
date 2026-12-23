# Step 05 notes: relational databases on Neon

**Live MCP URL:** https://learn-mcp-step-05.aqma.workers.dev/mcp

The server now has a business database: Neon Postgres, reached from the Worker with `pg` (`src/db/client.ts`). Sign-in data stays in D1. Schema changes are numbered SQL files in `db/migrations/`, applied in order by `npm run db:migrate`, which records each one (with a checksum) in `schema_migrations`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run db:migrate` | Applies the migrations that haven't run yet (to `DATABASE_URL` from your shell, or else `.dev.vars`) |
| `npm run db:migrate:status` | Lists which migrations ran, and changes nothing |
| `npm run db:seed -- <company id>` | Copies the demo company's sample sales into your company. Safe to run twice |
| `npm run auth:migrate:local` / `auth:migrate:remote` | The D1 auth migrations from step 4 (renamed from `db:migrate:*`), now for this step's own D1, `learn-mcp-auth-step-05` |

## Deployment

- **Worker:** `learn-mcp-step-05`, at the URL above.
- **Business data:** the Neon branch `step-05`, migrated with `0001` to `0004` and set as the `DATABASE_URL` secret. Local runs and tests use the `step-05-dev` branch from `.dev.vars`.
- **Sign-in:** its own D1 database, `learn-mcp-auth-step-05`, and its own `BETTER_AUTH_SECRET`. Step 4's `learn-mcp-auth` can't be shared: Better Auth encrypts its token-signing key in D1 with `BETTER_AUTH_SECRET`, and step 4's secret is different. So step 5 has its own accounts and companies, and step 4 keeps working untouched.

## Tools

The notes tools, resources and prompt from steps 2 to 4 (and the `NOTES` KV binding) are gone. `get_current_user` and `list_company_members` stay. Three new tools read the sales data, all with `readOnlyHint: true`, and all scoped to the caller's company (`org_id` from the verified token, never from the model):

| Tool | What it does |
| --- | --- |
| `describe_schema` | The five tables' columns, primary, foreign and unique keys and checks, read from Postgres's own catalog, plus how many rows the caller's company has in each |
| `answer_business_question` | One of ten named questions (`monthly_revenue`, `top_products`, `top_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `customer_order_history`, `products_never_sold`, `price_changes`, `largest_orders`), each a fixed query in `src/sales/questions.ts` with the company as `$1` |
| `compare_designs` | Asks one question (`customer_cities`, `product_catalog` or `revenue_by_category`) of both the spreadsheet and the normalized tables, and lists the differences and the anomaly behind them |

The model never sends SQL: it picks a name from an enum, and the values travel as query parameters. `test/sales.test.ts` signs two fresh companies in, seeds one, and checks that each sees only its own rows, including when they call at the same time.

## From a spreadsheet to 3NF

### The spreadsheet (`0001_create_flat_sales.sql`)

A small electronics-accessories distributor's sales from 1 Dec 2025 to 29 Nov 2026, as one sheet: `staging.flat_sales`, 904 rows, 364 orders, 12 customers, 16 products, $113,605.25 in sales. Every row is one order line and repeats the customer's name, email and city and the product's name, category and price.

It shows all three anomalies (each demonstrated inside `begin … rollback`):

- **Update anomaly.** Harbor Street Mart appears on 30 rows. It moved in June, and its rows now say Austin (15) and Round Rock (15). Changing its email on only its newest order left one customer with two emails.
- **Insert anomaly.** A new product can't be added until someone buys it: `insert … (product_name, product_category, unit_price)` fails because `order_number` can't be null.
- **Delete anomaly.** Cancelling order SO-00361, the only barcode scanner sale, deletes the product, its $129 price and the whole "Store Equipment" category.

### 1NF: one value per cell, and a real key (`0002_first_normal_form.sql`)

- **Rule:** every cell holds a single value, and a key identifies every row.
- **What broke it:** `product_name` and `product_category` held lists on three rows (`'Phone Case, Screen Protector, Phone Stand'`), and their `unit_price` was the products' prices added together. The only key was `row_id`, the sheet's row number, which says nothing about the sale.
- **Fix:** `staging.sales_1nf`, one product per row, keyed by `(order_number, product_name)`. Each split product takes its own category and price from its other sales. The migration checks that the split prices add up to the original cell and that total sales are unchanged.

### 2NF: every column depends on the whole key (`0003_second_normal_form.sql`)

- **Rule:** in 1NF, and no non-key column depends on only part of a composite key.
- **What broke it:** with the key `(order_number, product_name)`, `order_date` and the three `customer_*` columns depend on `order_number` alone, and `product_category` on `product_name` alone. Only `unit_price` and `quantity` depend on both.
- **Fix:** `staging.orders_2nf` (one row per order), `staging.products_2nf` (one row per product, with its current list price) and `staging.order_lines_2nf` (the line facts). If any order's lines had disagreed about its date or customer, the primary key would have stopped the migration.

### 3NF: no non-key column depends on another non-key column (`0004_third_normal_form.sql`)

- **Rule:** in 2NF, and no transitive dependency (key → A → B).
- **What broke it:** in `orders_2nf`, `order_number → customer_email → customer_name, customer_city`. The customer's details depend on who the customer is, not on the order, which is how one customer got two cities. In `products_2nf`, `product_name → product_category`: a category is a thing of its own that could be renamed without any product changing.
- **Fix:** `customers` and `categories` become tables, and `orders` and `products` point at them by key. Each customer is kept once, with their latest details (Harbor Street Mart is now in Round Rock, once).

The 3NF tables live in `public`, and the anomalies are gone: a product can exist before its first sale, and cancelling SO-00361 removes the order and its lines (`on delete cascade`) but keeps the barcode scanner and its price.

### A copy on purpose: `order_items.unit_price`

3NF says a price belongs to the product, and `products.list_price` is that price: what the product sells for today. But `order_items.unit_price` is what the customer actually paid on that order, and it must not change when the catalog does. The power bank shows why: its list price is now $26.00, while its older order lines keep the $24.50 they were sold at. Without this copy, raising a price would silently rewrite last year's revenue.

## Companies in every key (book lesson 19.7)

Every company's rows share the same tables, so every table starts with `org_id`, the company from step 4's sign-in:

- **Primary keys include the company:** `(org_id, customer_id)`, `(org_id, order_number)`, `(org_id, order_number, product_id)` and so on. Two companies can each have an order SO-00001.
- **Foreign keys include the company too:** an order points at `(org_id, customer_id)`, so it can only reference a customer of the same company. Tested: inserting an order for another company that names customer 1 fails with `violates foreign key constraint "orders_org_id_customer_id_fkey"`.
- **Constraints:** `NOT NULL` on every column, `CHECK` for non-empty names, a plausible email, the `SO-00000` order-number format, a positive quantity and non-negative prices, and `UNIQUE (org_id, name)` for products and categories and `UNIQUE (org_id, email)` for customers.
- **Indexes** on the foreign keys and on `(org_id, order_date)`, because Postgres indexes primary keys and unique columns but not foreign keys.

The sample data loads into a demo company, `org_id = 'demo'`. `npm run db:seed -- <company id>` copies it into a real company. Because the company is part of every key, the copy keeps the same ids and every link still lines up. My company (`MTfSNvE8VUHZBdIUIaHt9xzeAQNrGhKc`) is seeded on the dev branch, and both companies total $113,605.25, the same as the spreadsheet.

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "contains"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        integer category_id PK
        text name "UNIQUE per company"
    }
    products {
        text org_id PK, FK
        integer product_id PK
        integer category_id FK
        text name "UNIQUE per company"
        numeric list_price "price today, >= 0"
    }
    customers {
        text org_id PK
        integer customer_id PK
        text name
        text email "UNIQUE per company"
        text city
    }
    orders {
        text org_id PK, FK
        text order_number PK "SO-00000"
        integer customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        text order_number PK, FK
        integer product_id PK, FK
        integer quantity "> 0"
        numeric unit_price "price paid, a copy on purpose"
    }
```

Every foreign key includes `org_id`, so every arrow stays inside one company.
