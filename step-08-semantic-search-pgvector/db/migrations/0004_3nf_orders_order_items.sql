-- 0004 (3NF): no non-key column depends on another non-key column.
-- orders holds order-level facts; order_items holds line facts. customer city lives only in customers;
-- product name/category/price live only in products. unit_price on order_items is a deliberate copy
-- of the sale price at time of sale (breaks 3NF on purpose; must not change when catalog price changes).
CREATE TABLE IF NOT EXISTS orders (
    org_id      text NOT NULL,
    order_id    text NOT NULL,
    customer_id text NOT NULL,
    ordered_at  timestamptz NOT NULL,
    PRIMARY KEY (org_id, order_id),
    FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE IF NOT EXISTS order_items (
    org_id     text NOT NULL,
    order_id   text NOT NULL,
    line_no    integer NOT NULL,
    product_id text NOT NULL,
    quantity   integer NOT NULL CHECK (quantity > 0),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0),  -- sale price snapshot; intentional copy
    PRIMARY KEY (org_id, order_id, line_no),
    FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
    FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Tenant scoping: org_id in every key/FK prevents any row referencing another company's row.
CREATE INDEX IF NOT EXISTS order_items_org_product ON order_items (org_id, product_id);
CREATE INDEX IF NOT EXISTS orders_org_customer ON orders (org_id, customer_id);
