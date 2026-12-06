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

/**
 * Step 21 owns its own database.
 *
 * The steps 5 to 20 sales schema also has a `public.products`, but keyed by
 * (org_id, text product_id) and with no `id` column. Pointed at that database,
 * this migration gets as far as stock_movements and then dies with
 * "column \"id\" referenced in foreign key constraint does not exist", leaving
 * half a schema behind.
 *
 * So check first, and stop with one clear sentence: the capstone is a separate
 * product with its own tables, so it gets its own Neon branch or project.
 */
async function preflight(client) {
  const { rows } = await client.query(
    `select column_name
       from information_schema.columns
      where table_schema = 'public' and table_name = 'products'`,
  );
  if (rows.length === 0) return null;
  if (rows.some((row) => row.column_name === "id")) return null;

  return [
    "This database already holds the steps 5 to 20 sales schema: public.products",
    "exists there without the uuid `id` column this migration's foreign keys use.",
    "",
    "Step 21 is its own product with its own tables, so give it its own database:",
    "  1. Neon console -> your project -> Branches -> New branch, named step-21",
    "     (a brand-new project works too).",
    "  2. Copy that branch's pooled connection string.",
    "  3. Put it in .dev.vars as NEON_DATABASE_URL and as",
    "     CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE.",
    "  4. Point your Hyperdrive config at the same branch and copy its id into",
    "     wrangler.jsonc.",
    "  5. Run npm run db:migrate again.",
    "",
    "Nothing was written by this run.",
  ].join("\n");
}

async function migrate() {
  const client = await pool.connect();
  try {
    // Which branch am I about to change? The host names it, and nothing secret
    // is printed. Most migration mistakes are simply the wrong branch.
    try {
      console.log(`Neon host: ${new URL(connectionString).host}`);
    } catch {
      // A connection string URL() cannot parse is still handed to pg, which
      // gives the better error below.
    }

    const problem = await preflight(client);
    if (problem) {
      console.error(problem);
      process.exitCode = 1;
      return;
    }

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
      // Ek file = ek transaction: agar beech mein koi statement fail ho to poori
      // file roll back ho jati hai, aur dobara chalane par aadha bana hua schema
      // nahi milta. (Postgres mein DDL bhi transactional hai.)
      await client.query("begin");
      try {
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
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => {});
        console.error(`\n${file} was rolled back: nothing from it is in the database.`);
        throw error;
      }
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
