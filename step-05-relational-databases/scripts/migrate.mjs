#!/usr/bin/env node
/**
 * Apply the numbered SQL files in db/migrations/ to this step's Neon branch.
 *
 *   npm run db:migrate
 *
 * The connection string comes from NEON_DATABASE_URL, or from .dev.vars when it
 * is not in the environment, so local runs need no extra setup. The
 * schema_migrations table records what ran, so a migration is applied once, in
 * order, and a new one is simply added to the end.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { neon } from "@neondatabase/serverless";

function readDevVars(name) {
  if (!existsSync(".dev.vars")) return undefined;
  const line = readFileSync(".dev.vars", "utf8")
    .split("\n")
    .find((entry) => entry.trim().startsWith(`${name}=`));
  if (!line) return undefined;
  return line.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "");
}

const connectionString = process.env.NEON_DATABASE_URL ?? readDevVars("NEON_DATABASE_URL");
if (!connectionString) {
  console.error(
    "NEON_DATABASE_URL is not set. Put this step's Neon connection string (pooled) in .dev.vars, or export it before running.",
  );
  process.exit(1);
}

/**
 * Split a migration file into single statements.
 *
 * The Neon HTTP driver runs one statement per request, so a file with several
 * `create table` statements has to be sent one at a time. This splitter respects
 * single quotes, dollar-quoted blocks and comments, so a semicolon inside them
 * is not mistaken for the end of a statement.
 */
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

    if (char === "$") {
      const match = /^\$[A-Za-z_0-9]*\$/.exec(sql.slice(index));
      if (match) {
        const tag = match[0];
        const end = sql.indexOf(tag, index + tag.length);
        const stop = end === -1 ? sql.length : end + tag.length;
        current += sql.slice(index, stop);
        index = stop;
        continue;
      }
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

const sql = neon(connectionString);
const migrationsDir = join(process.cwd(), "db", "migrations");
const files = readdirSync(migrationsDir)
  .filter((file) => file.endsWith(".sql"))
  .sort();

await sql.query(
  "create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now())",
);

const applied = new Set(
  (await sql.query("select name from public.schema_migrations")).map((row) => row.name),
);

let ran = 0;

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
      await sql.query(statement);
    } catch (error) {
      console.error(`\n${file} failed at statement ${position + 1}:\n${statement}\n`);
      throw error;
    }
  }

  await sql.query("insert into public.schema_migrations (name) values ($1)", [file]);
  ran += 1;
}

console.log(`\nDone: ${ran} migration${ran === 1 ? "" : "s"} applied, ${files.length - ran} already up to date.`);
const counts = await sql.query(
  `select
     (select count(*) from public.orders) as orders,
     (select count(*) from public.order_items) as order_lines,
     (select count(*) from staging.flat_sales) as flat_rows`,
);
console.log("Demo data:", counts[0]);
