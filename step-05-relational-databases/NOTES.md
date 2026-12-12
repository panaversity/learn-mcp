https://learn-mcp-step-05.bashartc14.workers.dev/mcp

# Step 05: Flat sales to a relational model

## Staging data and anomalies

The first migration, `db/migrations/001_staging_flat_sales.sql`, creates `staging.flat_sales` and loads 243 spreadsheet-like rows covering January through December 2025. The regular rows repeat the customer's name, email and city, and the product's name, category and price for each order line. Three deliberately messy rows store multiple product lines as comma-separated values in a single cell. The rows belong to the demo company `demo-stockroom`.

Run `npm run db:demo-anomalies` to see the counts and reproduce each anomaly. Each change is contained in a transaction and rolled back.

**Update anomaly.** A customer's city is copied into every order row. Changing one copy leaves contradictory customer facts:

```sql
BEGIN;
WITH one_copy AS (
  SELECT min(source_row) AS source_row
  FROM staging.flat_sales
  WHERE org_id = 'demo-stockroom' AND customer_email = 'amina.yusuf@example.test'
)
UPDATE staging.flat_sales AS s
SET customer_city = 'Test correction'
FROM one_copy
WHERE s.source_row = one_copy.source_row;
SELECT customer_email, count(DISTINCT customer_city) AS city_versions
FROM staging.flat_sales
WHERE org_id = 'demo-stockroom' AND customer_email = 'amina.yusuf@example.test'
GROUP BY customer_email;
ROLLBACK;
```

The demo produces two city versions after changing one repeated row. Migration `005_consistent_demo_customers.sql` first fixes the sample so each customer has one consistent city; the inconsistency above is introduced only inside the rolled-back example.

**Insert anomaly.** The flat table requires an order and a product before it can store a customer, so a new prospect cannot be recorded by itself:

```sql
BEGIN;
INSERT INTO staging.flat_sales (customer_name, customer_email, customer_city)
VALUES ('Insert-only prospect', 'prospect@example.test', 'Karachi');
-- Expected: NOT NULL violation (order_id is required, as are order and product facts).
ROLLBACK;
```

The runnable demo catches this expected `NOT NULL` violation with a savepoint. It does not leave a failed transaction open.

**Delete anomaly.** Deleting a buyer's only order also erases the only copy of that buyer's name, email and city. The demo inserts a temporary one-order customer, deletes that order and confirms zero rows remain for that customer, then rolls the transaction back.

## 1NF: one value per cell

**Rule:** each cell contains one atomic value, and each row represents one order line. In the staging table, `product_name`, `category_name`, `quantity` and `unit_price` break this rule in the three comma-separated rows: each cell contains a list rather than one value.

Migration `002_normalize_1nf.sql` creates `normalization.sales_1nf`. It splits those four aligned lists by their ordinal position, producing one row per product line. Its key is `(org_id, order_id, line_number)`. The regular one-product rows remain one row each; 243 staging rows become 247 1NF order-line rows.

The 1NF table still repeats order and customer details on every line. Atomic cells do not by themselves remove duplication.

## 2NF: depend on the whole key

**Rule:** every non-key column must depend on the whole candidate key, not only part of a composite key. In `sales_1nf`, the key is `(org_id, order_id, line_number)`. `order_date`, `customer_name`, `customer_email` and `customer_city` depend only on `(org_id, order_id)`, so they depend on only part of that key. Quantity and sale price describe the full order line.

Migration `003_normalize_2nf.sql` moves the order-level columns into `normalization.orders_2nf`, product catalog facts into `normalization.products_2nf`, and line-specific quantity and price into `normalization.order_items_2nf`. The order-item key retains `org_id` and references its order and product using the same `org_id`, so links cannot cross companies.

## 3NF: no transitive non-key dependencies

**Rule:** non-key columns depend on the key, the whole key, and nothing but the key. In `orders_2nf`, `customer_email` determines `customer_name` and `customer_city`; those customer facts therefore depend on the order key through another non-key value. The migration also gives category its own table so category names are stored once and constrained as a company-scoped catalog value.

Migration `004_normalize_3nf.sql` creates the final `public.customers`, `public.categories`, `public.products`, `public.orders` and `public.order_items` tables and loads the `demo-stockroom` data. `org_id` appears in every table and every primary key. Every foreign key includes `org_id` as well as the referenced ID. Thus an order item for one company cannot reference another company's order or product. The schema uses `NOT NULL`, `CHECK`, and company-scoped `UNIQUE` constraints to protect required values, positive quantities, nonnegative prices, and duplicate customer emails, category names and product names.

`order_items.unit_price` intentionally copies the product's price at the time of sale. `products.current_price` is today's catalog price; changing it must not rewrite what a customer paid on a past order. The order-line price is a historical transaction fact.

```mermaid
erDiagram
    CUSTOMERS {
        text org_id PK
        text customer_id PK
        text full_name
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
        text category_id FK
        text name UK
        numeric current_price
    }
    ORDERS {
        text org_id PK
        text order_id PK
        text customer_id FK
        date ordered_at
    }
    ORDER_ITEMS {
        text org_id PK
        text order_id PK, FK
        smallint line_number PK
        text product_id FK
        integer quantity
        numeric unit_price
    }
    CUSTOMERS ||--o{ ORDERS : places
    CATEGORIES ||--o{ PRODUCTS : groups
    ORDERS ||--|{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : sold_as
```

## Seed the signed-in company's data

The normalized demo company is seeded by migration 004. `scripts/seed-company.ts` copies the final five tables plus the staging and intermediate normalization data into a chosen company inside one transaction, preserving company-scoped IDs and leaving existing rows intact. After signing in to this Step 5 server, set `SEED_ORG_ID` to the active company ID from the verified sign-in context and run:

```powershell
$env:SEED_ORG_ID = '<your active company ID>'
npm run db:seed-company
```

The script intentionally requires the company ID rather than accepting it as a model/tool argument. The Step 5 business-data tools query these company-scoped tables; run the seed against the same Neon branch the Worker uses before browsing that company's sales through MCP.

## Reflection

What I learned: I learned how 1NF, 2NF and 3NF move repeated sales facts into tables with clear keys, and why org_id belongs in every key and relationship to keep company data separate.
What was hard and how I got past it: The hardest part was getting migrations to run against the correct Neon branch; I checked the environment file and applied the numbered migrations in order.
What I will learn next on my own: I will learn how Hyperdrive and row-level security can protect and scale these company-scoped sales queries in Step 6.
