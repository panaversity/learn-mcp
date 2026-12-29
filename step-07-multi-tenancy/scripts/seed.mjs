// Seed script: copies the demo company (STOCKROOM) data into your own company
// so your signed-in account sees sample sales data.
// Usage: ORG_ID=your-org NEON_DB_URL=... node scripts/seed.mjs
import { Pool } from "pg";

const orgId = process.env.ORG_ID;
const url = process.env.NEON_DB_URL || process.env.DATABASE_URL;
if (!orgId || !url) {
  console.error("Set ORG_ID and NEON_DB_URL before running.");
  process.exit(1);
}

const pool = new Pool({ connectionString: url });
pool.on("error", (e) => console.error("Pool error:", e));

async function run() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", ["STOCKROOM"]);

    // Copy categories
    await client.query(`
      INSERT INTO categories (org_id, name)
      SELECT $1, name FROM categories WHERE org_id = 'STOCKROOM'
      ON CONFLICT (org_id, name) DO NOTHING`, [orgId]);

    // Copy customers
    await client.query(`
      INSERT INTO customers (org_id, name, email, city)
      SELECT $1, name, email, city FROM customers WHERE org_id = 'STOCKROOM'
      ON CONFLICT (org_id, email) DO NOTHING`, [orgId]);

    // Copy products (map category by name)
    await client.query(`
      INSERT INTO products (org_id, name, category_id, current_price)
      SELECT $1, p.name,
        (SELECT c2.category_id FROM categories c2 WHERE c2.org_id = $1 AND c2.name = c.name),
        p.current_price
      FROM products p JOIN categories c ON c.org_id = 'STOCKROOM' AND c.category_id = p.category_id
      WHERE p.org_id = 'STOCKROOM'
      ON CONFLICT (org_id, name) DO NOTHING`, [orgId]);

    // Copy orders (map customer by email)
    await client.query(`
      INSERT INTO orders (org_id, order_id, customer_id, order_date)
      SELECT $1, o.order_id,
        (SELECT cu.customer_id FROM customers cu WHERE cu.org_id = $1 AND cu.email = c.email),
        o.order_date
      FROM orders o JOIN customers c ON c.org_id = 'STOCKROOM' AND c.customer_id = o.customer_id
      WHERE o.org_id = 'STOCKROOM'
      ON CONFLICT (org_id, order_id) DO NOTHING`, [orgId]);

    // Copy order_items (map product by name)
    await client.query(`
      INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
      SELECT $1, oi.order_id,
        (SELECT p2.product_id FROM products p2 WHERE p2.org_id = $1 AND p2.name = p.name),
        oi.quantity, oi.unit_price
      FROM order_items oi JOIN products p ON p.org_id = 'STOCKROOM' AND p.product_id = oi.product_id
      WHERE oi.org_id = 'STOCKROOM'
      ON CONFLICT (org_id, order_id, product_id) DO NOTHING`, [orgId]);

    await client.query("COMMIT");
    console.log(`Seeded company ${orgId} from STOCKROOM demo data.`);
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Seed failed:", err.message);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

run().catch((e) => { console.error(e); process.exit(1); });
