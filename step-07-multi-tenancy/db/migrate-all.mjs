// Step 07: run numbered migrations across EVERY tenant database (shared + each dedicated enterprise DB).
// Connection strings come from env (git-ignored); NEVER printed. No remote in tests; no secrets in logs.
//   DATABASE_URL                      shared DB owner connection (required)
//   ENTERPRISE_DATABASE_URLS          comma-separated enterprise DB owner connections (optional; not committed)
// Why not read `tenants` here? That table is under FORCED row-level security, so even the owner sees only the
// company in `app.tenant_id`; one connection cannot enumerate every tenant. The operator therefore supplies each
// enterprise owner URL explicitly (the binding NAME in `tenants` is routing metadata, not a connection string).
// Applies db/migrations/*.sql once per DB (schema_migrations). As OWNER (non-superuser, NOBYPASSRLS).
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrate = join(__dirname, "migrate.mjs");

const shared = process.env.DATABASE_URL;
if (!shared) { console.error("DATABASE_URL is not set (value not shown). Aborting."); process.exit(1); }

function redact(s) { return String(s).replace(/postgres(ql)?:\/\/[^\s"']+/gi, "postgres://[redacted]"); }

const targets = new Set([shared]);
for (const u of (process.env.ENTERPRISE_DATABASE_URLS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) targets.add(u);

// `tenants.database_binding_name` identifies the Worker's Hyperdrive binding; the matching owner connection for
// each enterprise DB is supplied in ENTERPRISE_DATABASE_URLS (never stored in `tenants`, never committed/printed).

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
