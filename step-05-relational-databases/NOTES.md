# Step 05: Relational Databases & Normalization

## Live Server URL
https://learn-mcp-step-05.sas4211.workers.dev/mcp

## Summary
This step connects the MCP server to **Neon serverless Postgres** for business data, while keeping auth in Cloudflare D1. The sales schema is normalized (1NF → 3NF) with row-level security by `org_id`. Read-only tools expose the schema and answer parameterized business questions.

## Walkthrough: Normalizing the Flat Table
We started with `staging.flat_sales`, a flat spreadsheet-style table where every order line repeated customer details, product details, and category names, and even stored multiple products in a single comma-separated cell. 

We normalized it through three forms:

### 1st Normal Form (1NF)
- **Rule:** Eliminate repeating groups and ensure atomic values (every cell contains a single scalar value, not a list or array).
- **Exact columns that broke it:** `product_name` and `category` on order 37 stored `"Mouse Sem Fio, Cabo HDMI"` and `"Electronics,Accessories"` in a single cell.
- **Fix:** We split multi-valued cells into individual rows and moved line items into an `order_items` table.

### 2nd Normal Form (2NF)
- **Rule:** Meet 1NF, and eliminate partial functional dependencies where non-key attributes depend on only part of a composite primary key.
- **Exact columns that broke it:** The composite primary key of flat sales was `(org_id, order_id)`. However, customer attributes (`customer_name`, `customer_email`, `customer_city`) depended only on the customer, not the order ID. Product attributes (`product_name`, `category`, `unit_price`) depended only on the product.
- **Fix:** We extracted `customers`, `products`, and `orders` into separate tables.

### 3rd Normal Form (3NF)
- **Rule:** Meet 2NF, and eliminate transitive dependencies where non-key attributes depend on other non-key attributes rather than directly on the primary key.
- **Exact columns that broke it:** In `products`, `category` depended on `product_name` (or a product ID), not directly on the product's primary key.
- **Fix:** We extracted `categories` into its own table, so products reference `category_id` via a foreign key.

---

### Controlled Denormalization (`unit_price` on `order_items`)
We kept `unit_price` as a column on `order_items`. **Why?** Because a product's price can change over time (discounts, inflation, price hikes). If we always read `products.current_price`, historical orders would retroactively change price when current prices update. Storing `unit_price` at the time of sale preserves historical integrity.

---

## Tenant Isolation & Multi-Tenancy (Book Lesson 19.7)
Every table (`customers`, `categories`, `products`, `orders`, `order_items`) includes `org_id` as part of its primary key and foreign keys. For example:
- `customers`: `PRIMARY KEY (org_id, customer_id)`, `UNIQUE (org_id, email)`
- `products`: `PRIMARY KEY (org_id, product_id)`, `FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)`
- `order_items`: `PRIMARY KEY (org_id, order_id, product_id)`, `FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id)`

This guarantees at the database constraint level that **no row can ever reference another company's row**.

---

## Entity-Relationship Diagram (Mermaid)

```mermaid
erDiagram
    organizations {
        string org_id PK
        string name
        string tier
        string region
    }
    customers {
        string org_id PK, FK
        bigint customer_id PK
        string name
        string email
        string city
    }
    categories {
        string org_id PK, FK
        bigint category_id PK
        string name
    }
    products {
        string org_id PK, FK
        bigint product_id PK
        string name
        bigint category_id FK
        numeric current_price
    }
    orders {
        string org_id PK, FK
        bigint order_id PK
        bigint customer_id FK
        timestamp order_date
    }
    order_items {
        string org_id PK, FK
        bigint order_id PK, FK
        bigint product_id PK, FK
        int quantity
        numeric unit_price
    }

    organizations ||--o{ customers : "has"
    organizations ||--o{ categories : "has"
    organizations ||--o{ products : "has"
    organizations ||--o{ orders : "has"
    organizations ||--o{ order_items : "has"
    categories ||--o{ products : "contains"
    customers ||--o{ orders : "places"
    orders ||--o{ order_items : "has lines"
    products ||--o{ order_items : "ordered as"
```

## Database Schema (Neon)

### Core Tables (normalized)
| Table | Purpose | Key Columns |
|-------|---------|-------------|
| `organizations` | Tenant registry | `org_id` (PK), `name`, `tier`, `region` |
| `categories` | Product categories per org | `category_id` (PK), `org_id`, `name` |
| `products` | Product catalog per org | `product_id` (PK), `org_id`, `name`, `category_id`, `current_price` |
| `customers` | Customers per org | `customer_id` (PK), `org_id`, `name`, `email`, `city` |
| `orders` | Orders per org | `order_id` (PK), `org_id`, `customer_id`, `order_date` |
| `order_items` | Line items with sale price (copy-on-purpose) | `org_id`, `order_id`, `product_id` (composite PK) |

## Tools Implemented
- `describe_schema`: Describe normalized tables, columns, PKs, FKs.
- `answer_business_question`: Answer fixed sales questions (monthly_revenue, top_products, etc.).
- `compare_designs`: Compare flat vs normalized for a question + anomalies.

## Design Decisions
- **Neon for business data, D1 for auth only** — separation of concerns.
- **Normalized schema (1NF→3NF)** — prevents update, insert, and delete anomalies.
- **Copy-on-purpose** — `order_items.unit_price` records sale price, independent of `products.current_price`.
- **org_id on every row** — tenant isolation at the database level.
