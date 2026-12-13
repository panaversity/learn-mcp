-- 0005: seed a disposable demo company (local test data only; no real customers).
-- Runs before 0006 (RLS), AND sets the company the same way for the owner too: once FORCE row-level security is
-- on, owner-side seed/migration scripts that touch business rows must also set_config('app.tenant_id', <org>, true)
-- inside the transaction, or they would see/write nothing. This migration is wrapped in BEGIN/COMMIT by migrate.mjs.
SELECT set_config('app.tenant_id', 'org-demo', true);

INSERT INTO customers (org_id, customer_id, name, email, city) VALUES
    ('org-demo','cust-1','Ada Lovelace','ada@example.com','London')
ON CONFLICT DO NOTHING;

INSERT INTO categories (org_id, category_id, name) VALUES
    ('org-demo','cat-books','Books'),('org-demo','cat-hw','Hardware')
ON CONFLICT DO NOTHING;

INSERT INTO products (org_id, product_id, name, category_id, unit_price) VALUES
    ('org-demo','prod-1','Pragmatic Programmer','cat-books',39.99),
    ('org-demo','prod-2','Mechanical Keyboard','cat-hw',89.50)
ON CONFLICT DO NOTHING;

INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES
    ('org-demo','order-1','cust-1','2026-01-15 10:00:00+00')
ON CONFLICT DO NOTHING;

INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES
    ('org-demo','order-1',1,'prod-1',1,39.99),
    ('org-demo','order-1',2,'prod-2',1,89.50)
ON CONFLICT DO NOTHING;

-- mirror into flat staging for compare_designs (1NF-clean flat but not normalized)
INSERT INTO staging.flat_sales (org_id, order_id, ordered_at, customer_name, customer_email, customer_city, product_name, category, product_price, unit_price, quantity, line_no) VALUES
    ('org-demo','order-1','2026-01-15 10:00:00+00','Ada Lovelace','ada@example.com','London','Pragmatic Programmer','Books',39.99,39.99,1,1),
    ('org-demo','order-1','2026-01-15 10:00:00+00','Ada Lovelace','ada@example.com','London','Mechanical Keyboard','Hardware',89.50,89.50,1,2);
