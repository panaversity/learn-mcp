-- 0002 (1NF): one value per cell, no repeating groups. Split multi-product cells into order_items.
-- Still denormalized (customer/product repeated) so 2NF/3NF anomalies remain; fixed in 0003/0004.
CREATE TABLE IF NOT EXISTS order_items_1nf (
    org_id          text        NOT NULL,
    order_id        text        NOT NULL,
    ordered_at      timestamptz NOT NULL,
    customer_name   text        NOT NULL,
    customer_email  text        NOT NULL,
    customer_city   text        NOT NULL,
    product_name    text        NOT NULL,
    category        text        NOT NULL,
    product_price   numeric(12,2) NOT NULL,
    unit_price      numeric(12,2) NOT NULL,
    quantity        integer     NOT NULL CHECK (quantity > 0),
    line_no         integer     NOT NULL,
    PRIMARY KEY (org_id, order_id, line_no)
);
