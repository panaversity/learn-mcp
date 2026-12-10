// TEST-ONLY local Postgres harness (NOT used by the Worker; NOT a product feature).
// Creates a throwaway test database + least-privilege roles, applies db/migrations, seeds two companies.
// Admin (superuser) connection from env TEST_ADMIN_DATABASE_URL; falls back to a local Docker default.
// No secrets are printed. Test passwords are randomly generated per run for a throwaway local DB; admin URL from TEST_ADMIN_DATABASE_URL. The committed local default targets a disposable Docker Postgres, never a real/production secret.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const { Client } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, "..", "db", "migrations");

function randomPassword() { return globalThis.crypto.randomUUID().replace(/-/g, '') + globalThis.crypto.randomUUID().replace(/-/g, ''); }

export const TEST_DB = "step21_test";
export const OWNER_PASSWORD = randomPassword(); // throwaway, generated, local test DB only
export const CONNECTOR_PASSWORD = randomPassword(); // throwaway, generated, local test DB only
export const BYPASS_PASSWORD = randomPassword(); // throwaway, generated, local test DB only

const ADMIN_URL =
  process.env.TEST_ADMIN_DATABASE_URL ?? "postgresql://postgres:testpass@127.0.0.1:55432/postgres";

function quoteIdent(s) { return '"' + s.replace(/"/g, '""') + '"'; }

// Build the test-role URLs from the admin URL's host/port so a pgvector-enabled container on another port
// (TEST_ADMIN_DATABASE_URL) is used instead of the hard-coded default. Passwords are freshly generated.
function testBaseUrl(user, password) {
  const u = new URL(ADMIN_URL);
  const port = u.port || "5432";
  return `${u.protocol}//${user}:${password}@${u.hostname}:${port}/${TEST_DB}`;
}

// Re-create or re-use a throwaway test role. A shared local test cluster may already have the role from
// another step's run; DROP ROLE fails while it still owns objects, so fall back to ALTER ROLE.
async function ensureRole(admin, name, password, attributes) {
  try {
    await admin.query(`CREATE ROLE ${name} LOGIN NOSUPERUSER ${attributes} PASSWORD '${password}'`);
  } catch {
    await admin.query(`ALTER ROLE ${name} LOGIN NOSUPERUSER ${attributes} PASSWORD '${password}'`);
  }
}

export async function setupTestDatabase() {
  const admin = new Client({ connectionString: ADMIN_URL });
  admin.on("error", () => {});
  await admin.connect();
  try {
    // fresh database
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(TEST_DB)} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${quoteIdent(TEST_DB)}`);

    // least-privilege OWNER role (runs migrations; owns schema; NOT superuser; NOBYPASSRLS; can create connector)
    await ensureRole(admin, "stockroom_owner", OWNER_PASSWORD, "CREATEROLE");
    // TEST-ONLY role to PROVE row-level security is what isolates tenants (not our application filtering).
    await ensureRole(admin, "stockroom_test_bypass", BYPASS_PASSWORD, "BYPASSRLS");

    const dbName = quoteIdent(TEST_DB);
    await admin.query(`GRANT CONNECT ON DATABASE ${dbName} TO stockroom_owner`);
    await admin.query(`GRANT CONNECT ON DATABASE ${dbName} TO stockroom_test_bypass`);
    await admin.query(`ALTER DATABASE ${dbName} OWNER TO stockroom_owner`);
  } finally {
    await admin.end().catch(() => {});
  }

  // The `vector` extension is NOT a "trusted" extension, so only a superuser can CREATE it. In production
  // (Neon) the branch owner installs it; in this throwaway local cluster the admin provisions it once here so
  // migration 0008's `CREATE EXTENSION IF NOT EXISTS vector` is a no-op. Test-infra only; no product behaviour.
  {
    const adminDb = new Client({ connectionString: new URL(`/${TEST_DB}`, ADMIN_URL).toString() });
    adminDb.on("error", () => {});
    await adminDb.connect();
    try {
      await adminDb.query(`CREATE EXTENSION IF NOT EXISTS vector`);
    } finally {
      await adminDb.end().catch(() => {});
    }
  }

  const ownerUrl = testBaseUrl("stockroom_owner", OWNER_PASSWORD);
  const db = new Client({ connectionString: ownerUrl });
  db.on("error", () => {});
  await db.connect();
  try {
    await db.query(`GRANT CREATE ON SCHEMA public TO stockroom_owner`);
    await db.query(`GRANT USAGE ON SCHEMA public TO stockroom_owner`);
    await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);

    const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      const sql = readFileSync(join(migrationsDir, file), "utf8");
      await db.query("BEGIN");
      try {
        await db.query(sql);
        await db.query(`INSERT INTO schema_migrations (name) VALUES ($1)`, [file]);
        await db.query("COMMIT");
      } catch (err) {
        await db.query("ROLLBACK");
        throw err;
      }
    }

    // connector login password (throwaway); production sets this separately, never in migration SQL
    await db.query(`ALTER ROLE stockroom_connector PASSWORD '${CONNECTOR_PASSWORD}'`);

    // grants for the TEST-ONLY bypass role (proves RLS is the real guard); no TRUNCATE
    await db.query(`GRANT USAGE ON SCHEMA public TO stockroom_test_bypass`);
    await db.query(`GRANT USAGE ON SCHEMA staging TO stockroom_test_bypass`);
    await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO stockroom_test_bypass`);
    await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON staging.flat_sales TO stockroom_test_bypass`);
    await db.query(`REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM stockroom_test_bypass`);
    await db.query(`REVOKE TRUNCATE ON staging.flat_sales FROM stockroom_test_bypass`);

    await seedOrg(db, "org-other");
  } finally {
    await db.end().catch(() => {});
  }

  return {
    TEST_DB,
    ownerUrl,
    connectorUrl: testBaseUrl("stockroom_connector", CONNECTOR_PASSWORD),
    bypassUrl: testBaseUrl("stockroom_test_bypass", BYPASS_PASSWORD),
  };
}

// Seed a second company (matrix tenant). Owner sets app.tenant_id like any tenant-scoped owner script must.
async function seedOrg(db, org) {
  await db.query("BEGIN");
  try {
    await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [org]);
    await db.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,'cust-1','Other Co','other@example.com','Nowhere') ON CONFLICT DO NOTHING`, [org]);
    await db.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1,'cat-1','Widgets') ON CONFLICT DO NOTHING`, [org]);
    await db.query(`INSERT INTO products (org_id, product_id, name, category_id, unit_price) VALUES ($1,'prod-1','Other Product','cat-1',123.45) ON CONFLICT DO NOTHING`, [org]);
    await db.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,'order-other','cust-1', now()) ON CONFLICT DO NOTHING`, [org]);
    await db.query(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,'order-other',1,'prod-1',1,123.45) ON CONFLICT DO NOTHING`, [org]);
    await db.query(`INSERT INTO staging.flat_sales (org_id, order_id, ordered_at, customer_name, customer_email, customer_city, product_name, category, product_price, unit_price, quantity, line_no)
                    VALUES ($1,'order-other', now(),'Other Co','other@example.com','Nowhere','Other Product','Widgets',123.45,123.45,1,1) ON CONFLICT DO NOTHING`, [org]);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  }
}

// CLI: `node test/setup-postgres.mjs` prints which DB it prepared (no secrets, no row data).
if (import.meta.url === `file://${process.argv[1]}`) {
  setupTestDatabase()
    .then((r) => { console.log(`test database ready: ${r.TEST_DB}`); })
    .catch((err) => { console.error("setup failed:", String(err.message ?? err)); process.exitCode = 1; });
}

