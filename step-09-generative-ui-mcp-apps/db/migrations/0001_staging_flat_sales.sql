-- 0001: raw, messy spreadsheet staging. One row per order line; repeats customer + product; NOT normalized.
CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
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
    quantity        integer     NOT NULL,
    line_no         integer     NOT NULL
);
-- no primary key; repeating groups; facts duplicated. 1NF/2NF/3NF anomalies live here.
