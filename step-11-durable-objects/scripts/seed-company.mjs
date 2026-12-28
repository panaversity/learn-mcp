// TEST DATA ONLY (not used by the Worker): seed one company's rows in the step's Neon branch so the
// draft tools can be tried end to end (add_to_draft -> submit_draft needs a real customer and product).
//
// Usage: node scripts/seed-company.mjs <orgId>
//   - <orgId> is the company id from the sign-in database (D1 `organization.id`) you connected as.
//   - DATABASE_URL comes from the environment, or from the git-ignored .dev.vars in this folder.
//
// Additive and idempotent (ON CONFLICT DO NOTHING); it never deletes anything. The connection string is
// never printed. Rows are written under row-level security, exactly like a normal tenant request.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

if (!process.env.DATABASE_URL) {
  try {
    for (const line of readFileSync(join(root, ".dev.vars"), "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    // .dev.vars may not exist; DATABASE_URL can come from the environment instead.
  }
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set (value not shown). Aborting.");
  process.exit(1);
}

const orgId = process.argv[2];
if (!orgId) {
  console.error("Usage: node scripts/seed-company.mjs <orgId>");
  process.exit(1);
}

function redact(s) {
  return String(s).replace(/postgres(ql)?:\/\/[^\s"']+/gi, "postgres://[redacted]");
}

const client = new pg.Client({ connectionString: databaseUrl });
client.on("error", (err) => console.error("pg client error:", err.message));

try {
  await client.connect();
  await client.query("BEGIN");
  // Same tenant setting the Worker's forTenant() helper uses; parameter-bound, transaction-local.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    `INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,'cust-test-1','Test Customer','test@example.com','Karachi') ON CONFLICT DO NOTHING`,
    [orgId],
  );
  await client.query(
    `INSERT INTO categories (org_id, category_id, name) VALUES ($1,'cat-test','Test Category') ON CONFLICT DO NOTHING`,
    [orgId],
  );
  await client.query(
    `INSERT INTO products (org_id, product_id, name, category_id, unit_price) VALUES ($1,'prod-test-1','Test Widget','cat-test',19.99), ($1,'prod-test-2','Test Gadget','cat-test',49.50) ON CONFLICT DO NOTHING`,
    [orgId],
  );
  await client.query("COMMIT");
  console.log("Seeded for the given company: customer cust-test-1, products prod-test-1 and prod-test-2.");
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("Seed failed:", redact(err?.message ?? String(err)));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
