CREATE SCHEMA IF NOT EXISTS normalization;

CREATE TABLE normalization.sales_1nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  line_number SMALLINT NOT NULL CHECK (line_number > 0),
  customer_name TEXT NOT NULL CHECK (length(trim(customer_name)) > 0),
  customer_email TEXT NOT NULL CHECK (position('@' IN customer_email) > 1),
  customer_city TEXT NOT NULL CHECK (length(trim(customer_city)) > 0),
  product_name TEXT NOT NULL CHECK (length(trim(product_name)) > 0),
  category_name TEXT NOT NULL CHECK (length(trim(category_name)) > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_number)
);

INSERT INTO normalization.sales_1nf
  (org_id, order_id, order_date, line_number, customer_name, customer_email,
   customer_city, product_name, category_name, quantity, unit_price)
SELECT
  s.org_id, s.order_id, s.order_date, p.ordinality::smallint,
  s.customer_name, lower(trim(s.customer_email)), s.customer_city,
  trim(p.product), trim(c.category), trim(q.quantity)::integer,
  trim(pr.price)::numeric(12,2)
FROM staging.flat_sales AS s
CROSS JOIN LATERAL unnest(string_to_array(s.product_name, ', ')) WITH ORDINALITY AS p(product, ordinality)
CROSS JOIN LATERAL unnest(string_to_array(s.category_name, ', ')) WITH ORDINALITY AS c(category, ordinality)
CROSS JOIN LATERAL unnest(string_to_array(s.quantity, ', ')) WITH ORDINALITY AS q(quantity, ordinality)
CROSS JOIN LATERAL unnest(string_to_array(s.unit_price, ', ')) WITH ORDINALITY AS pr(price, ordinality)
WHERE p.ordinality = c.ordinality
  AND p.ordinality = q.ordinality
  AND p.ordinality = pr.ordinality;
