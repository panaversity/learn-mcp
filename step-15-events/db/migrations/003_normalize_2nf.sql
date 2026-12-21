CREATE TABLE normalization.orders_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_email TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE normalization.products_2nf (
  org_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE normalization.order_items_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_number SMALLINT NOT NULL,
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id) REFERENCES normalization.orders_2nf (org_id, order_id),
  FOREIGN KEY (org_id, product_name) REFERENCES normalization.products_2nf (org_id, product_name)
);

INSERT INTO normalization.orders_2nf
SELECT DISTINCT org_id, order_id, order_date, customer_email, customer_name, customer_city
FROM normalization.sales_1nf;

INSERT INTO normalization.products_2nf
SELECT DISTINCT org_id, product_name, category_name
FROM normalization.sales_1nf;

INSERT INTO normalization.order_items_2nf
SELECT org_id, order_id, line_number, product_name, quantity, unit_price
FROM normalization.sales_1nf;
