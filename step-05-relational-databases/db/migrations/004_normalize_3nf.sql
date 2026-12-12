CREATE TABLE public.customers (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  customer_id TEXT NOT NULL CHECK (length(trim(customer_id)) > 0),
  full_name TEXT NOT NULL CHECK (length(trim(full_name)) > 0),
  email TEXT NOT NULL CHECK (position('@' IN email) > 1),
  city TEXT NOT NULL CHECK (length(trim(city)) > 0),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE public.categories (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  category_id TEXT NOT NULL CHECK (length(trim(category_id)) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE public.products (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  product_id TEXT NOT NULL CHECK (length(trim(product_id)) > 0),
  category_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  current_price NUMERIC(12,2) NOT NULL CHECK (current_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  order_id TEXT NOT NULL CHECK (length(trim(order_id)) > 0),
  customer_id TEXT NOT NULL,
  ordered_at DATE NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
  org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
  order_id TEXT NOT NULL,
  line_number SMALLINT NOT NULL CHECK (line_number > 0),
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

INSERT INTO public.customers (org_id, customer_id, full_name, email, city)
SELECT s.org_id, 'cus-' || md5(lower(s.customer_email)), min(s.customer_name), lower(s.customer_email), min(s.customer_city)
FROM normalization.sales_1nf AS s
GROUP BY s.org_id, lower(s.customer_email);

INSERT INTO public.categories (org_id, category_id, name)
SELECT s.org_id, 'cat-' || md5(lower(s.category_name)), lower(s.category_name)
FROM normalization.sales_1nf AS s
GROUP BY s.org_id, lower(s.category_name);

INSERT INTO public.products (org_id, product_id, category_id, name, current_price)
SELECT s.org_id, 'prd-' || md5(lower(s.product_name)), c.category_id, s.product_name, max(s.unit_price)
FROM normalization.sales_1nf AS s
JOIN public.categories AS c ON c.org_id = s.org_id AND c.name = lower(s.category_name)
GROUP BY s.org_id, s.product_name, c.category_id;

INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
SELECT o.org_id, o.order_id, 'cus-' || md5(lower(o.customer_email)), o.order_date
FROM normalization.orders_2nf AS o;

INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
SELECT i.org_id, i.order_id, i.line_number, 'prd-' || md5(lower(i.product_name)), i.quantity, i.unit_price
FROM normalization.order_items_2nf AS i;
