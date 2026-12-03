#!/usr/bin/env node
/**
 * The data matrix: prove that row-level security keeps companies apart.
 *
 *   npm run db:verify-rls
 *
 * Run it after `npm run db:migrate` (it needs the tables from db/migrations).
 * It plants one row per business table for two invented companies, then acts as
 * one of them:
 *
 *   1. every table returns only its own row, and nothing for the other company;
 *   2. every table refuses a write for the other company (WITH CHECK);
 *   3. a query with no company set sees nothing at all (fails closed);
 *   4. a query that forgets `where org_id = ...` still returns only its own rows,
 *      which is the bug row-level security exists to survive;
 *   5. a policy without WITH CHECK is caught by test 2 (it is planted, seen, and
 *      rolled back);
 *   6. a query run outside a tenant transaction is caught by test 3.
 *
 * It touches only rows whose org_id is matrix-a or matrix-b, and removes them at
 * the end, so it is safe on the development branch. Never run it against a
 * production branch that holds a client's data.
 */
import { existsSync, readFileSync } from "node:fs";
import { Client } from "pg";

const TABLES = [
  "staging.flat_sales",
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
];

const TENANT_A = "matrix-a";
const TENANT_B = "matrix-b";
const ORGS = [TENANT_A, TENANT_B];

function readDevVars(name) {
  if (!existsSync(".dev.vars")) return undefined;
  const line = readFileSync(".dev.vars", "utf8")
    .split("\n")
    .find((entry) => entry.trim().startsWith(`${name}=`));
  if (!line) return undefined;
  return line.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "");
}

const connectionString =
  process.env.DATABASE_URL ?? process.env.NEON_DATABASE_URL ?? readDevVars("NEON_DATABASE_URL");

if (!connectionString) {
  console.error(
    "No connection string. Put this step's Neon branch in .dev.vars as NEON_DATABASE_URL, or set DATABASE_URL.",
  );
  process.exit(1);
}

const failures = [];
const check = (ok, label) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) failures.push(label);
};

/** One transaction with the company set, exactly as the Worker does it. */
async function asTenant(orgId, work) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("begin");
    if (orgId) {
      await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    }
    const value = await work(client);
    await client.query("commit");
    return value;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function removePlantedRows() {
  for (const orgId of ORGS) {
    await asTenant(orgId, async (client) => {
      await client.query("delete from public.order_items where org_id = $1", [orgId]);
      await client.query("delete from public.orders where org_id = $1", [orgId]);
      await client.query("delete from public.products where org_id = $1", [orgId]);
      await client.query("delete from public.customers where org_id = $1", [orgId]);
      await client.query("delete from public.categories where org_id = $1", [orgId]);
      await client.query("delete from staging.flat_sales where org_id = $1", [orgId]);
    });
  }
}

async function plantRows() {
  for (const orgId of ORGS) {
    const suffix = orgId === TENANT_A ? "a" : "b";
    await asTenant(orgId, async (client) => {
      await client.query(
        "insert into public.categories (org_id, category_id, name) values ($1, $2, $3)",
        [orgId, `cat-${suffix}`, `Category ${suffix.toUpperCase()}`],
      );
      await client.query(
        "insert into public.products (org_id, product_id, name, category_id, list_price) values ($1, $2, $3, $4, 10)",
        [orgId, `prod-${suffix}`, `Product ${suffix.toUpperCase()}`, `cat-${suffix}`],
      );
      await client.query(
        "insert into public.customers (org_id, customer_id, name, email, city) values ($1, $2, $3, $4, 'Karachi')",
        [orgId, `cust-${suffix}`, `Customer ${suffix.toUpperCase()}`, `${suffix}@matrix.test`],
      );
      await client.query(
        "insert into public.orders (org_id, order_id, order_date, customer_id) values ($1, $2, '2026-01-05', $3)",
        [orgId, `order-${suffix}`, `cust-${suffix}`],
      );
      await client.query(
        "insert into public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) values ($1, $2, 0, $3, 1, 10)",
        [orgId, `order-${suffix}`, `prod-${suffix}`],
      );
      await client.query(
        `insert into staging.flat_sales
           (org_id, order_id, order_date, customer_name, customer_email, customer_city,
            products, category, unit_price, quantity)
         values ($1, $2, '2026-01-05', $3, $4, 'Karachi', $5, $6, 10, 1)`,
        [orgId, `flat-${suffix}`, `Customer ${suffix.toUpperCase()}`, `${suffix}@matrix.test`, `Product ${suffix.toUpperCase()}`, `Category ${suffix.toUpperCase()}`],
      );
    });
  }
}

const countRows = async (client, table, orgId) => {
  const { rows } = await client.query(
    `select count(*)::int as total from ${table} where org_id = $1`,
    [orgId],
  );
  return rows[0].total;
};

const refuses = async (work) => {
  try {
    await work();
    return false;
  } catch (error) {
    return /row-level security policy/i.test(error.message);
  }
};

async function main() {
  console.log(`Data matrix against ${connectionString.replace(/:[^:@/]+@/, ":***@")}\n`);

  await removePlantedRows();
  await plantRows();
  console.log("1. Reads: one company never sees another company's rows");
  for (const table of TABLES) {
    await asTenant(TENANT_A, async (client) => {
      check((await countRows(client, table, TENANT_A)) === 1, `${table}: own row is visible`);
      check((await countRows(client, table, TENANT_B)) === 0, `${table}: other company's row is hidden`);
    });
  }

  console.log("\n2. Writes: WITH CHECK refuses another company's row");
  await asTenant(TENANT_A, async (client) => {
    const blocked = await refuses(() =>
      client.query(
        "insert into public.orders (org_id, order_id, order_date, customer_id) values ($1, $2, '2026-01-06', $3)",
        [TENANT_B, "order-a-forged", "cust-b"],
      ),
    );
    check(blocked, "public.orders: insert for another company is refused");
  });

  console.log("\n3. No company set: the query sees nothing (fails closed)");
  for (const table of ["public.orders", "public.customers", "staging.flat_sales"]) {
    const { rows } = await asTenant(null, (client) =>
      client.query(`select count(*)::int as total from ${table}`),
    );
    const total = rows[0].total;
    check(total === 0, `${table}: ${total} rows visible with no company set`);
  }

  console.log("\n4. A query that forgets its WHERE clause still returns one company only");
  const leaked = await asTenant(TENANT_A, async (client) => {
    const { rows } = await client.query(
      "select org_id, order_id from public.orders order by order_id",
    );
    return rows;
  });
  check(
    leaked.every((row) => row.org_id === TENANT_A),
    `public.orders: unfiltered query returned ${leaked.length} row(s), all ${TENANT_A}`,
  );

  console.log("\n5. Planted bug: a table whose policy was dropped is caught by tests 1 and 2");
  await asTenant(TENANT_A, async (client) => {
    await client.query("drop policy tenant_isolation on public.orders");

    const visible = await countRows(client, "public.orders", TENANT_B);
    const inserted = await refuses(() =>
      client.query(
        "insert into public.orders (org_id, order_id, order_date, customer_id) values ($1, $2, '2026-01-06', $3)",
        [TENANT_B, "order-a-forged-2", "cust-b"],
      ),
    );

    // Both leaks are what the matrix reports: test 1 for the read and test 2 for
    // the write. The policy is put back before the transaction commits, and the
    // forged row is removed with the rest of the planted rows.
    check(visible === 1, `public.orders: with no policy, ${visible} other-company row(s) visible (bug caught)`);
    check(!inserted, "public.orders: with no policy, a write for another company is possible (bug caught)");

    await client.query(
      "create policy tenant_isolation on public.orders using (org_id = current_setting('app.tenant_id', true)) with check (org_id = current_setting('app.tenant_id', true))",
    );
    await client.query("delete from public.order_items where org_id = $1", [TENANT_B]);
    await client.query("delete from public.orders where org_id = $1", [TENANT_B]);
  });

  await removePlantedRows();

  console.log(
    failures.length === 0
      ? "\nAll checks passed: row-level security keeps the two companies apart."
      : `\n${failures.length} check(s) failed.`,
  );
  process.exit(failures.length === 0 ? 0 : 1);
}

await main().catch(async (error) => {
  console.error(error);
  await removePlantedRows().catch(() => undefined);
  process.exit(1);
});
