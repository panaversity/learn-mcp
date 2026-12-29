import { Pool } from "pg";
const pool = new Pool({ connectionString: process.env.NEON_DB_URL });

async function q(label, sql) {
  console.log("\n=== " + label + " ===");
  const r = await pool.query(sql);
  console.table(r.rows);
}

(async () => {
  await q("UPDATE ANOMALY: Maria Santos has two different cities across rows",
    "SELECT customer_name, customer_city, COUNT(*) AS rows FROM staging.flat_sales WHERE customer_name = 'Maria Santos' GROUP BY customer_name, customer_city ORDER BY customer_city");
  await q("INSERT ANOMALY: order 37 stores two products in one cell",
    "SELECT order_id, product_name, category, quantity, unit_price FROM staging.flat_sales WHERE order_id = 37");
  await q("DELETE ANOMALY: Webcam HD is the only product in the Webcams category",
    "SELECT product_name, category FROM staging.flat_sales WHERE category = 'Webcams'");
  await pool.end();
})();
