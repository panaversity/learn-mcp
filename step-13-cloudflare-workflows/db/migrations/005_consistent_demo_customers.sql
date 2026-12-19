WITH canonical_city AS (
  SELECT customer_email, min(customer_city) AS city
  FROM staging.flat_sales
  WHERE org_id = 'demo-stockroom'
  GROUP BY customer_email
)
UPDATE staging.flat_sales AS s
SET customer_city = c.city
FROM canonical_city AS c
WHERE s.org_id = 'demo-stockroom' AND s.customer_email = c.customer_email;

WITH canonical_city AS (
  SELECT customer_email, min(customer_city) AS city
  FROM normalization.sales_1nf
  WHERE org_id = 'demo-stockroom'
  GROUP BY customer_email
)
UPDATE normalization.sales_1nf AS s
SET customer_city = c.city
FROM canonical_city AS c
WHERE s.org_id = 'demo-stockroom' AND s.customer_email = c.customer_email;

WITH canonical_city AS (
  SELECT customer_email, min(customer_city) AS city
  FROM normalization.orders_2nf
  WHERE org_id = 'demo-stockroom'
  GROUP BY customer_email
)
UPDATE normalization.orders_2nf AS o
SET customer_city = c.city
FROM canonical_city AS c
WHERE o.org_id = 'demo-stockroom' AND o.customer_email = c.customer_email;

UPDATE public.customers AS customer
SET city = canonical.city
FROM (
  SELECT customer_email, min(customer_city) AS city
  FROM staging.flat_sales
  WHERE org_id = 'demo-stockroom'
  GROUP BY customer_email
) AS canonical
WHERE customer.org_id = 'demo-stockroom' AND customer.email = canonical.customer_email;
