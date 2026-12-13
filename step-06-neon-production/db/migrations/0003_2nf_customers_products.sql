-- 0003 (2NF): in composite-key tables, every fact depends on the WHOLE key.
-- Pull customer + product facts out of order lines into their own keyed tables (+ org_id).
CREATE TABLE IF NOT EXISTS customers (
    org_id    text NOT NULL,
    customer_id text NOT NULL,
    name      text NOT NULL,
    email     text NOT NULL,
    city      text NOT NULL,
    PRIMARY KEY (org_id, customer_id),
    UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS categories (
    org_id      text NOT NULL,
    category_id text NOT NULL,
    name        text NOT NULL,
    PRIMARY KEY (org_id, category_id),
    UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS products (
    org_id      text NOT NULL,
    product_id  text NOT NULL,
    name        text NOT NULL,
    category_id text NOT NULL,
    unit_price  numeric(12,2) NOT NULL CHECK (unit_price >= 0),
    PRIMARY KEY (org_id, product_id),
    UNIQUE (org_id, name),
    FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);
