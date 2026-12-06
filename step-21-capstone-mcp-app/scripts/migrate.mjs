#!/usr/bin/env node
/**
 * Apply migrations using pg over Hyperdrive.
 * 
 *   npm run db:migrate
 * 
 * Connection string aata hai .dev.vars se ya NEON_DATABASE_URL se.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";

function readDevVars(name) {
  if (!existsSync(".dev.vars")) return undefined;
  const line = readFileSync(".dev.vars", "utf8")
    .split("\n")
    .find((entry) => entry.trim().startsWith(`${name}=`));
  if (!line) return undefined;
  return line.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "");
}

// Connection string Hyperdrive se
const connectionString = process.env.NEON_DATABASE_URL ?? readDevVars("NEON_DATABASE_URL");
if (!connectionString) {
  console.error(
    "NEON_DATABASE_URL is not set. Put this step's Neon pooled connection string in .dev.vars, or export it before running.",
  );
  process.exit(1);
}

const pool = new Pool({
  connectionString: connectionString,
  // Hyperdrive ke leiye important: caching disabled
});

// Statement splitter (same logic lekin sirf comments le taap karata hai)
function splitStatements(sql) {
  const statements = [];
  let current = "";
  let index = 0;

  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];

    if (char === "-" && next === "-") {
      const end = sql.indexOf("\n", index);
      const stop = end === -1 ? sql.length : end;
      current += sql.slice(index, stop);
      index = stop;
      continue;
    }

    if (char === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2);
      const stop = end === -1 ? sql.length : end + 2;
      current += sql.slice(index, stop);
      index = stop;
      continue;
    }

    if (char === "'") {
      let stop = index + 1;
      while (stop < sql.length) {
        if (sql[stop] === "'" && sql[stop + 1] === "'") {
          stop += 2;
          continue;
        }
        if (sql[stop] === "'") break;
        stop += 1;
      }
      current += sql.slice(index, stop + 1);
      index = stop + 1;
      continue;
    }

    if (char === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
      index += 1;
      continue;
    }

    current += char;
    index += 1;
  }

  if (current.trim()) statements.push(current.trim());
  return statements;
}

async function migrate() {
  const client = await pool.connect();
  try {
    // schema_migrations table banayen
    await client.query(`
      create table if not exists public.schema_migrations (
        name text primary key, 
        applied_at timestamptz not null default now()
      )
    `);
    
    // Already applied migrations layen
    const applied = new Set(
      (await client.query("select name from public.schema_migrations")).rows.map((row) => row.name),
    );

    let ran = 0;
    const migrationsDir = join(process.cwd(), "db", "migrations");
    const files = readdirSync(migrationsDir)
      .filter((file) => file.endsWith(".sql"))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`skipped  ${file} (already applied)`);
        continue;
      }

      const body = readFileSync(join(migrationsDir, file), "utf8");
      const statements = splitStatements(body);

      console.log(`applying ${file} (${statements.length} statements)`);
      for (const [position, statement] of statements.entries()) {
        try {
          await client.query(statement);
        } catch (error) {
          console.error(`\n${file} failed at statement ${position + 1}:\n${statement}\n`);
          throw error;
        }
      }

      await client.query(
        "insert into public.schema_migrations (name) values ($1)",
        [file],
      );
      ran += 1;
      console.log(`  applied ${file}`);
    }

    console.log(
      `\nDone: ${ran} migration${ran === 1 ? "" : "s"} applied, ${
        files.length - ran
      } already up to date.`,
    );

    // Inventory data check: proves the migration created the tables it says.
    const counts = await client.query(`
      select
        (select count(*) from public.suppliers) as suppliers,
        (select count(*) from public.products) as products,
        (select count(*) from public.stock_movements) as movements,
        (select count(*) from public.purchase_orders) as purchase_orders
    `);
    console.log("Inventory data:", counts.rows[0]);
  } finally {
    client.release();
  }
}

migrate().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
