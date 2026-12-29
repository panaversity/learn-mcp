// Migration runner: applies db/migrations/*.sql to every tenant database.
// - The shared database (shared Hyperdrive config) once.
// - Each dedicated tenant database (each configured Hyperdrive binding) once.
// This keeps every tenant schema in step; no tool depends on which tier a company uses.
// Run with: npm run db:migrate:all (uses NEON_DB_URL / HYPERDRIVE bindings via env)
import { Pool } from "pg";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const migDir = path.join(root, "db", "migrations");

const files = fs
  .readdirSync(migDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const sql = (file) => fs.readFileSync(path.join(migDir, file), "utf8");

// Databases to migrate, in order. Each entry has a name and a connection string.
// HYPERDRIVE connectionString comes from the binding (production) or NEON_DB_URL (dev).
const sharedUrl =
  process.env.HYPERDRIVE_CONNECTION_STRING ||
  process.env.NEON_DB_URL ||
  process.env.DATABASE_URL;
if (!sharedUrl) {
  console.error("Set HYPERDRIVE_CONNECTION_STRING or NEON_DB_URL before running migrations.");
  process.exit(1);
}

const databases = [{ name: "shared", url: sharedUrl }];

// Dedicated tenant databases: one entry per configured Hyperdrive binding.
// In production these come from the cf Hyperdrive bindings; for local runs we
// read them from env vars HYPERDRIVE_BIGBOX_CONNECTION_STRING, etc.
const dedicatedBindings = ["HYPERDRIVE_BIGBOX"];
for (const binding of dedicatedBindings) {
  const url = process.env[`${binding}_CONNECTION_STRING`];
  if (url) {
    databases.push({ name: binding.toLowerCase(), url });
  }
}

async function run() {
  const migrationsTable = `
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  for (const db of databases) {
    const pool = new Pool({ connectionString: db.url, max: 5 });
    const client = await pool.connect();
    try {
      await client.query(migrationsTable);
      const { rows } = await client.query("SELECT name FROM _migrations");
      const applied = new Set(rows.map((r) => r.name));

      // Set the company for this migration run so RLS/WITH CHECK doesn't block seed writes.
      await client.query("SELECT set_config('app.tenant_id', 'migration', true)");

      for (const file of files) {
        if (applied.has(file)) {
          console.log(`[${db.name}] skip  ${file}`);
          continue;
        }
        console.log(`[${db.name}] apply ${file} ...`);
        await client.query("BEGIN");
        try {
          await client.query(sql(file));
          await client.query("INSERT INTO _migrations (name) VALUES ($1)", [file]);
          await client.query("COMMIT");
          console.log(`[${db.name}]   ok`);
        } catch (err) {
          await client.query("ROLLBACK");
          console.error(`[${db.name}] FAIL: ${err.message}`);
          process.exit(1);
        }
      }
      console.log(`[${db.name}] done`);
    } finally {
      client.release();
      await pool.end();
    }
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
