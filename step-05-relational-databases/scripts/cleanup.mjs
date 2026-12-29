import { Pool } from "pg";
const pool = new Pool({ connectionString: process.env.NEON_DB_URL });
(async () => {
  for (const t of ["order_items", "orders", "products", "categories", "customers"]) {
    await pool.query("DROP TABLE IF EXISTS " + t + " CASCADE");
  }
  await pool.query("DELETE FROM _migrations WHERE name = $1", ["002_create_normalized_tables.sql"]);
  console.log("cleaned");
  await pool.end();
})();
