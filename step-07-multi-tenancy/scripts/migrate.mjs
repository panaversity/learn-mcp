// Migration runner: applies db/migrations/*.sql in filename order.
// Tracks applied migrations in a _migrations table so each runs once.
// Run with: npm run db:migrate (uses NEON_DB_URL from .dev.vars or env)
import { Pool } from "pg";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const migDir = path.join(root, "db", "migrations");

const url = process.env.NEON_DB_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("Set NEON_DB_URL (or DATABASE_URL) before running migrations.");
  process.exit(1);
}

const pool = new Pool({ connectionString: url });
pool.on("error", (err) => console.error("Pool error:", err));

async function run() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS _migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const { rows } = await client.query("SELECT name FROM _migrations");
    const applied = new Set(rows.map((r) => r.name));

    await client.query("SELECT set_config('app.tenant_id', 'migration', true)");

    const files = fs.readdirSync(migDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`skip  ${file}`);
        continue;
      }
      const sql = fs.readFileSync(path.join(migDir, file), "utf8");
      console.log(`apply ${file} ...`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO _migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`  ok`);
      } catch (err) {
        await client.query("ROLLBACK");
        console.error(`  FAIL: ${err.message}`);
        process.exit(1);
      }
    }
    console.log("done");
  } finally {
    client.release();
    await pool.end();
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
