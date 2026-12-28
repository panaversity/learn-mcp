# Fresh migration check (Step 05)

Recorded 2026-12-09 for the Step 05 submission checklist item: *the migrations run cleanly on a fresh Neon branch*.

The Neon free plan is at its 10-branch limit, so a new branch could not be created. The disposable branch `step-05-test-20261206.` (`br-silent-truth-bdmopncx`, project `cold-bonus-45797050`) was used instead. It held only the `org-demo` seed data from an earlier migration test. Every table in `public` and `staging` was dropped, leaving an empty schema, and the migrations were applied from scratch.

The connection string was read from `neonctl connection-string` into the `DATABASE_URL` environment variable and never printed or committed.

## Reset

```
reset complete: 0 table(s) left
```

## `node db/migrate.mjs`

```
applied 0001_staging_flat_sales.sql
applied 0002_1nf_order_items.sql
applied 0003_2nf_customers_products.sql
applied 0004_3nf_orders_order_items.sql
applied 0005_seed_demo.sql
migrations complete: 5 file(s)
```

## Schema check

```
=== tables ===
public.categories
public.customers
public.order_items
public.order_items_1nf
public.orders
public.products
public.schema_migrations
staging.flat_sales
=== primary keys ===
categories PK(org_id,category_id)
customers PK(org_id,customer_id)
order_items PK(org_id,order_id,line_no)
order_items_1nf PK(org_id,order_id,line_no)
orders PK(org_id,order_id)
products PK(org_id,product_id)
schema_migrations PK(name)
=== foreign keys ===
order_items -> FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id)
order_items -> FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, product_id)
orders -> FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)
products -> FOREIGN KEY (org_id, category_id) REFERENCES categories(org_id, category_id)
=== seed counts (org-demo) ===
customers=1
categories=2
products=2
orders=1
order_items=2
flat_sales=2
=== applied migrations ===
0001_staging_flat_sales.sql
0002_1nf_order_items.sql
0003_2nf_customers_products.sql
0004_3nf_orders_order_items.sql
0005_seed_demo.sql
```

All five migrations applied in one transaction each, with no errors. The composite keys and foreign keys carry `org_id`, and the demo seed matches `0005`.
