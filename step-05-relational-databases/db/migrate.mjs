// Minimal numbered migration runner (local test DB). Applies db/migrations/*.sql in order, once.
// Connection string comes from env DATABASE_URL and is NEVER printed. No remote; no secrets in logs.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const { Client } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, "migrations");
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error("DATABASE_URL is not set (value not shown). Aborting.");
  process.exit(1);
}

const client = new Client({ connectionString: databaseUrl });
// Required: attach an error listener so a dropped connection is logged, not an unhandled crash.
// `redact()` strips connection strings / credentials; never log `err.query`, `err.parameters`, or `connectionString`.
client.on("error", (err) => {
  console.error("pg client error:", redact(err?.message ?? String(err)));
});

function redact(s) {
  return String(s).replace(/postgres(ql)?:\/\/[^\s"']+/gi, "postgres://[redacted]");
}

try {
  await client.connect();
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const already = await client.query(`SELECT 1 FROM schema_migrations WHERE name = $1`, [file]);
    if (already.rowCount) { console.log(`skip ${file} (already applied)`); continue; }
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query(`INSERT INTO schema_migrations (name) VALUES ($1)`, [file]);
      await client.query("COMMIT");
      console.log(`applied ${file}`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  }
  console.log(`migrations complete: ${files.length} file(s)`);
} catch (err) {
  console.error("migration failed:", redact(err.message));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
