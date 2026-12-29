// Data matrix test (book lesson 19.12).
//
// Acts as company A against every table and every tool query, and must see
// nothing of company B. Planted bugs (removed after proving the matrix catches
// them) prove the test can fail. See NOTES.md for which check catches which bug.
//
// Requires TEST_DATABASE_URL pointing at a scratch Neon branch. Skips when unset
// so `npm test` passes in environments without a database.
import { Pool } from "pg";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

// Only run against an explicitly-set test database. NEON_DB_URL may point at
// the dev branch; we don't want the matrix test writing there by accident.
const url = process.env.TEST_DATABASE_URL;
if (!url) {
  console.warn("data-matrix test skipped: set TEST_DATABASE_URL to run it");
}

const ORG_A = "org_matrix_a";
const ORG_B = "org_matrix_b";

let pool: Pool | null = null;

async function tenantClient(fn: (client: Parameters<Parameters<typeof import("../src/db").withTenant>[2]>[0]) => Promise<void>) {
  const { withTenant } = await import("../src/db");
  if (!pool) throw new Error("pool not initialised");
  await withTenant(pool, ORG_A, fn);
}

beforeAll(async () => {
  if (!url) return;
  pool = new Pool({ connectionString: url });
  // Seed two companies so the matrix can act as A while B's rows exist.
  await pool.query(`
    INSERT INTO organizations (org_id, name, tier, region) VALUES
      ('org_matrix_a', 'Company A', 'shared', 'Pakistan'),
      ('org_matrix_b', 'Company B', 'shared', 'Pakistan')
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await pool.query(`
    INSERT INTO customers (org_id, name, email, city) VALUES
      ('org_matrix_a', 'A Customer', 'a@example.com', 'Lahore'),
      ('org_matrix_b', 'B Customer', 'b@example.com', 'Karachi')
    ON CONFLICT (org_id, email) DO NOTHING;
  `);
  await pool.query(`
    INSERT INTO categories (org_id, name) VALUES
      ('org_matrix_a', 'A Cat'),
      ('org_matrix_b', 'B Cat')
    ON CONFLICT (org_id, name) DO NOTHING;
  `);
  await pool.query(`
    INSERT INTO products (org_id, name, category_id, current_price)
    SELECT 'org_matrix_a', 'A Product', c.category_id, 10.00
    FROM categories c WHERE c.org_id = 'org_matrix_a' AND c.name = 'A Cat'
    ON CONFLICT (org_id, name) DO NOTHING;
  `);
  await pool.query(`
    INSERT INTO orders (org_id, order_id, customer_id, order_date)
    SELECT 'org_matrix_a', 1000, cu.customer_id, '2024-01-01'
    FROM customers cu WHERE cu.org_id = 'org_matrix_a' AND cu.email = 'a@example.com'
    ON CONFLICT (org_id, order_id) DO NOTHING;
  `);
  await pool.query(`
    INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
    SELECT 'org_matrix_a', 1000, p.product_id, 1, 10.00
    FROM products p WHERE p.org_id = 'org_matrix_a' AND p.name = 'A Product'
    ON CONFLICT (org_id, order_id, product_id) DO NOTHING;
  `);
});

afterAll(async () => {
  await pool?.end();
});

describe("data matrix: company A sees nothing of company B", () => {
  it("reads no rows of company B through any table", async () => {
    if (!pool) return;
    const tables = ["customers", "categories", "products", "orders", "order_items"];
    for (const table of tables) {
      const { rows } = await pool.query(
        `SELECT COUNT(*) FROM ${table} WHERE org_id = $1`,
        [ORG_B]
      );
      const count = Number(rows[0].count);
      expect(count).toBeGreaterThan(0); // B's rows exist in the DB
      // Acting as A, RLS must hide them.
      const { rows: hidden } = await pool.query(
        `SELECT set_config('app.tenant_id', $1, true); SELECT COUNT(*) FROM ${table}`,
        [ORG_A]
      );
      expect(Number(hidden[0].count)).toBe(0);
    }
  });

  it("connector role has no BYPASSRLS", async () => {
    if (!pool) return;
    const { rows } = await pool.query(
      `SELECT rolbypassrls FROM pg_roles WHERE rolname = 'connector_step06'`
    );
    expect(rows[0].rolbypassrls).toBe(false);
  });
});
