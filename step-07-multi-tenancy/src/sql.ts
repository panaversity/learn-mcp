// Business SQL queries shared by the step-07 tools.
// Every query filters on org_id so it can only ever touch the signed-in
// company's rows; row-level security is the second guard (book lesson 19.8).

export const QUESTION_SQL: Record<string, string> = {
  monthly_revenue: `
    SELECT DATE_TRUNC('month', o.order_date) AS month,
           COALESCE(SUM(oi.unit_price * oi.quantity), 0) AS revenue,
           COUNT(DISTINCT o.order_id) AS order_count
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
    WHERE o.org_id = $1
    GROUP BY 1 ORDER BY 1`,
  top_products: `
    SELECT p.name AS product, p.current_price, SUM(oi.quantity) AS total_quantity,
           SUM(oi.unit_price * oi.quantity) AS total_revenue
    FROM order_items oi
    JOIN products p ON p.product_id = oi.product_id AND p.org_id = oi.org_id
    WHERE oi.org_id = $1
    GROUP BY p.name, p.current_price
    ORDER BY total_revenue DESC LIMIT 10`,
  best_customers: `
    SELECT c.name AS customer, c.city, COUNT(DISTINCT o.order_id) AS orders,
           SUM(oi.unit_price * oi.quantity) AS total_spend
    FROM orders o
    JOIN customers c ON c.customer_id = o.customer_id AND c.org_id = o.org_id
    JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
    WHERE o.org_id = $1
    GROUP BY c.name, c.city
    ORDER BY total_spend DESC LIMIT 10`,
  revenue_by_category: `
    SELECT cat.name AS category, SUM(oi.unit_price * oi.quantity) AS revenue,
           SUM(oi.quantity) AS units
    FROM order_items oi
    JOIN products p ON p.product_id = oi.product_id AND p.org_id = oi.org_id
    LEFT JOIN categories cat ON cat.category_id = p.category_id AND cat.org_id = p.org_id
    WHERE oi.org_id = $1 GROUP BY cat.name ORDER BY revenue DESC`,
  orders_by_month: `
    SELECT DATE_TRUNC('month', order_date) AS month, COUNT(*) AS orders
    FROM orders WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
  average_order_value: `
    SELECT COALESCE(AVG(order_total), 0) AS average_order_value
    FROM (SELECT o.order_id, SUM(oi.unit_price * oi.quantity) AS order_total
          FROM orders o JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
          WHERE o.org_id = $1 GROUP BY o.order_id) t`,
  city_sales: `
    SELECT c.city, COUNT(DISTINCT o.order_id) AS orders,
           SUM(oi.unit_price * oi.quantity) AS revenue
    FROM orders o
    JOIN customers c ON c.customer_id = o.customer_id AND c.org_id = o.org_id
    JOIN order_items oi ON oi.order_id = o.order_id AND oi.org_id = o.org_id
    WHERE o.org_id = $1 GROUP BY c.city ORDER BY revenue DESC`,
  repeat_customers: `
    SELECT COUNT(*) AS repeat_customers,
           COALESCE(SUM(order_count), 0) AS repeat_orders
    FROM (SELECT customer_id, COUNT(*) AS order_count
          FROM orders WHERE org_id = $1 GROUP BY customer_id HAVING COUNT(*) > 1) t`,
  product_revenue: `
    SELECT p.name AS product, SUM(oi.unit_price * oi.quantity) AS revenue
    FROM order_items oi
    JOIN products p ON p.product_id = oi.product_id AND p.org_id = oi.org_id
    WHERE oi.org_id = $1 GROUP BY p.name ORDER BY revenue DESC`,
  monthly_customers: `
    SELECT DATE_TRUNC('month', order_date) AS month,
           COUNT(DISTINCT customer_id) AS customers
    FROM orders WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
};

// SQL for compare_designs (flat vs normalized)
export const COMPARE_SQL: Record<string, { flat: string; normalized: string }> = {
  monthly_revenue: {
    flat: `SELECT DATE_TRUNC('month', order_date) AS month,
                  SUM(unit_price * quantity) AS revenue,
                  COUNT(DISTINCT order_id) AS order_count
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
    normalized: QUESTION_SQL.monthly_revenue,
  },
  top_products: {
    flat: `SELECT product_name AS product, SUM(quantity) AS total_quantity,
                  SUM(unit_price * quantity) AS total_revenue
           FROM staging.flat_sales WHERE org_id = $1
           GROUP BY product_name ORDER BY total_revenue DESC LIMIT 10`,
    normalized: QUESTION_SQL.top_products,
  },
  best_customers: {
    flat: `SELECT customer_name AS customer, customer_city AS city,
                  COUNT(DISTINCT order_id) AS orders,
                  SUM(unit_price * quantity) AS total_spend
           FROM staging.flat_sales WHERE org_id = $1
           GROUP BY customer_name, customer_city
           ORDER BY total_spend DESC LIMIT 10`,
    normalized: QUESTION_SQL.best_customers,
  },
};

// Business question names (shared with index.ts)
export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "orders_by_month",
  "average_order_value",
  "city_sales",
  "repeat_customers",
  "product_revenue",
  "monthly_customers",
] as const;
