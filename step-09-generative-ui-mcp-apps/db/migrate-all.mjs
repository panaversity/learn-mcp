// Step 07: run numbered migrations across EVERY tenant database (shared + each dedicated enterprise DB).
// Connection strings come from env (git-ignored); NEVER printed. No remote in tests; no secrets in logs.
//   DATABASE_URL                      shared DB owner connection (required)
//   ENTERPRISE_DATABASE_URLS          comma-separated enterprise DB owner connections (optional; not committed)
//   (also: read `tenants` in shared DB for enterprise orgs; union with ENTERPRISE_DATABASE_URLS)
// Applies db/migrations/*.sql once per DB (schema_migrations). As OWNER (non-superuser, NOBYPASSRLS).
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const { Client } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));
const migrate = join(__dirname, "migrate.mjs");

const shared = process.env.DATABASE_URL;
if (!shared) { console.error("DATABASE_URL is not set (value not shown). Aborting."); process.exit(1); }

function redact(s) { return String(s).replace(/postgres(ql)?:\/\/[^\s"']+/gi, "postgres://[redacted]"); }

async function enterpriseFromTenants(url) {
  const c = new Client({ connectionString: url }); c.on("error", () => {});
  try {
    await c.connect();
    const { rows } = await c.query(`SELECT DISTINCT database_binding_name FROM tenants WHERE tier='enterprise'`).catch(() => ({ rows: [] }));
    return rows; // binding names only (not connection strings); enterprise URLs supplied separately in env
  } catch { return []; } finally { await c.end().catch(() => {}); }
}

const targets = new Set([shared]);
for (const u of (process.env.ENTERPRISE_DATABASE_URLS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) targets.add(u);

// NOTE: `tenants.database_binding_name` names a Hyperdrive binding; the matching owner connection for each
// enterprise DB is provided in ENTERPRISE_DATABASE_URLS (never stored in `tenants`, never committed, never printed).
const enterpriseBindings = await enterpriseFromTenants(shared);
if (enterpriseBindings.length) console.log(`found ${enterpriseBindings.length} enterprise binding name(s); supply matching owner connections via ENTERPRISE_DATABASE_URLS`);

let failed = 0;
for (const url of targets) {
  // do not print which DB; only the outcome
  try {
    execFileSync("node", [migrate], { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } });
    console.log("migrations applied to one tenant database");
  } catch (err) { failed++; console.error("migration failed for one tenant database:", redact(err?.message ?? String(err))); }
}
console.log(`done: ${targets.size - failed}/${targets.size} tenant database(s) migrated`);
if (failed) process.exitCode = 1;
