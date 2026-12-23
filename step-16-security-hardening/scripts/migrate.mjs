// Applies the numbered SQL files in db/migrations/ to Neon, in order, once each
// (book lesson 19.6). Run it with:
//
//   npm run db:migrate            apply every migration that hasn't run yet
//   npm run db:migrate:status     list which migrations ran, change nothing
//
//   npm run db:migrate:production         the same, on your production branch
//
// From step 7 every tenant database has the same schema (TENANCY.md), so the
// same files run on each of them:
//
//   npm run db:migrate:all                every tenant database (dev branches)
//   npm run db:migrate:all:production     every tenant database (production)
//   npm run db:migrate -- --db=enterprise just one dedicated database
//
// It connects as the OWNER role (DATABASE_URL in .env, or in .env.production
// with --production; see scripts/owner-env.mjs). Only the owner may change the
// schema: the Worker's stockroom_app role can't.
//
// Every migration that runs is recorded in the schema_migrations table, with a
// checksum of the file. Next time, files already recorded are skipped, and a
// recorded file whose contents changed stops the run: never edit a migration
// that has run. Write a new, higher-numbered one instead.
//
// This is a plain Node script, not Worker code: it runs on your machine.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { dbName, directUrl, ownerDatabaseUrl, production, tenantDatabases } from "./owner-env.mjs";

const MIGRATIONS_DIR = "db/migrations";
// 0001_create_flat_sales.sql: four digits, an underscore, then a short name.
const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
// Any fixed number works; it only has to be the same for every run of this script.
const LOCK_ID = 5_0001;

const statusOnly = process.argv.includes("--status");
const targets = process.argv.includes("--all") ? tenantDatabases() : [{ name: dbName, url: ownerDatabaseUrl() }];

const files = existsSync(MIGRATIONS_DIR)
  ? readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()
  : [];
const badName = files.find((f) => !MIGRATION_FILE.test(f));
if (badName) {
  console.error(`${MIGRATIONS_DIR}/${badName}: name it like 0001_short_name.sql (four digits, lowercase).`);
  process.exit(1);
}

// One database at a time, in order; stop at the first one that fails, so a
// half-migrated fleet is easy to see and finish.
for (const target of targets) {
  // Neon advises running schema changes over a direct connection, not the pooler.
  const direct = directUrl(target.url);
  console.log(`[${target.name}] ${direct.hostname} / ${direct.pathname.slice(1)}${production ? " (production)" : ""}`);
  await migrate(direct);
  if (process.exitCode) break;
}

/** Applies every pending migration to one database, as its owner. */
async function migrate(direct) {
  const db = new pg.Client({ connectionString: direct.toString() });
  await db.connect();
  try {
    // Only one copy of this script may migrate at a time; a second one waits here.
    await db.query("select pg_advisory_lock($1)", [LOCK_ID]);

    // The record of what ran. --status only reads, so it never creates it.
    const { rows: [{ exists }] } = await db.query("select to_regclass('schema_migrations') is not null as exists");
    if (!exists && !statusOnly) {
      await db.query(`
        create table schema_migrations (
          filename   text        primary key,
          checksum   text        not null,
          applied_at timestamptz not null default now()
        )`);
    }

    const { rows } = exists || !statusOnly
      ? await db.query("select filename, checksum, applied_at from schema_migrations order by filename")
      : { rows: [] };
    const applied = new Map(rows.map((r) => [r.filename, r]));

    let ran = 0;
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      // Hash with LF line endings, so Git turning LF into CRLF on Windows (or
      // back) never looks like an edit to a migration that already ran.
      const checksum = createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
      const done = applied.get(file);

      if (done) {
        if (done.checksum !== checksum) {
          throw new Error(`${file} changed after it ran on ${done.applied_at.toISOString()}. Undo the edit and add a new migration instead.`);
        }
        console.log(`  ran      ${file}`);
        continue;
      }
      if (statusOnly) {
        console.log(`  pending  ${file}`);
        continue;
      }

      // The file and its record commit together, or neither does: a migration
      // that fails halfway leaves no half-built tables and is not recorded.
      await db.query("begin");
      try {
        await db.query(sql);
        await db.query("insert into schema_migrations (filename, checksum) values ($1, $2)", [file, checksum]);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw new Error(`${file} failed, nothing from it was kept: ${error.message}`);
      }
      console.log(`  applied  ${file}`);
      ran++;
    }

    // Recorded migrations whose file is gone are worth knowing about.
    for (const name of applied.keys()) {
      if (!files.includes(name)) console.log(`  missing  ${name} (recorded as run, but the file is gone)`);
    }

    if (files.length === 0) console.log(`No files in ${MIGRATIONS_DIR}/ yet.`);
    else if (!statusOnly) console.log(ran === 0 ? "Already up to date." : `Applied ${ran} migration(s).`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await db.end(); // also releases the advisory lock
  }
}
