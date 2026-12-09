// Copies the demo company's sample sales into YOUR company, so the account you
// sign in with in Claude or ChatGPT has data to explore.
//
//   npm run db:seed -- <your company id>
//
// Your company id is the `id` of your row in Better Auth's `organization`
// table (step 4). To list the companies in the deployed auth database:
//
//   npx wrangler d1 execute learn-mcp-auth --remote --command "select id, name from organization"
//
// It connects to DATABASE_URL like the migration script: from your shell if
// set, otherwise from .dev.vars. Safe to run twice: rows already there are
// left alone.
import { existsSync } from "node:fs";
import pg from "pg";

const DEMO_ORG = "demo";
const orgId = process.argv[2];
if (!orgId || orgId === DEMO_ORG) {
  console.error("Usage: npm run db:seed -- <your company id>   (not 'demo')");
  process.exit(1);
}

if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Add it to .dev.vars (see .dev.vars.example).");
  process.exit(1);
}

// Parents before children, so every foreign key finds its row. Because the
// company is part of every key, the copies keep the demo's ids: customer 3 of
// the demo becomes customer 3 of your company, and the links still line up.
const TABLES = [
  ["categories", "category_id, name"],
  ["products", "product_id, category_id, name, list_price"],
  ["customers", "customer_id, name, email, city"],
  ["orders", "order_number, customer_id, order_date"],
  ["order_items", "order_number, product_id, quantity, unit_price"],
];

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  // All tables or none: a half-copied company would have orders without lines.
  await db.query("begin");
  for (const [table, columns] of TABLES) {
    const { rowCount } = await db.query(
      `insert into ${table} (org_id, ${columns})
       overriding system value
       select $1, ${columns} from ${table} where org_id = $2
       on conflict do nothing`,
      [orgId, DEMO_ORG],
    );
    console.log(`  ${table.padEnd(12)} ${rowCount} row(s) copied`);
  }
  await db.query("commit");
  console.log(`Company ${orgId} now has the sample sales data.`);
} catch (error) {
  await db.query("rollback");
  console.error(`Nothing was copied: ${error.message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
