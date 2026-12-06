#!/usr/bin/env node
/**
 * Prove tenant isolation against a live Neon branch.
 *
 *   npm run db:verify-rls
 *
 * It needs NEON_DATABASE_URL (or .dev.vars). It writes nothing that survives:
 * every step runs in a transaction that is rolled back.
 *
 * The three checks are the data matrix from the book (lesson 19.12), applied to
 * this product's tables:
 *
 *   1. As company A, a row for company A can be written.
 *   2. As company A, a row for company B is refused by the WITH CHECK half of
 *      the policy.
 *   3. As company A, a query cannot see company B's rows even when no `where`
 *      clause names a company: that is the USING half.
 *
 * If any check fails, the deployment is not safe to use and the script exits 1.
 */
import { existsSync, readFileSync } from "node:fs";
import { Client } from "pg";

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
    "NEON_DATABASE_URL is not set. Put this step's Neon pooled connection string in .dev.vars, or export it before running.",
  );
  process.exit(1);
}

const COMPANY_A = "org_rls_probe_a";
const COMPANY_B = "org_rls_probe_b";

const client = new Client({ connectionString });

const results = [];

async function check(name, work, expectOk) {
  await client.query("begin");
  try {
    await client.query("select set_config('app.tenant_id', $1, true)", [COMPANY_A]);
    let failed = null;
    try {
      await work();
    } catch (error) {
      failed = error;
    }
    const ok = expectOk ? failed === null : failed !== null;
    results.push({ name, ok, detail: failed ? failed.message.split("\n")[0] : "no error" });
  } finally {
    await client.query("rollback");
  }
}

await client.connect();
try {
  await check(
    "company A can write a company A row",
    () =>
      client.query(
        "insert into public.suppliers (org_id, name) values ($1, 'RLS probe supplier')",
        [COMPANY_A],
      ),
    true,
  );

  await check(
    "company A cannot write a company B row",
    () =>
      client.query(
        "insert into public.suppliers (org_id, name) values ($1, 'RLS probe supplier')",
        [COMPANY_B],
      ),
    false,
  );

  // A real row for company B, written as company B, then read as company A.
  await client.query("begin");
  try {
    await client.query("select set_config('app.tenant_id', $1, true)", [COMPANY_B]);
    await client.query(
      "insert into public.suppliers (org_id, name) values ($1, 'Company B probe supplier')",
      [COMPANY_B],
    );
    await client.query("select set_config('app.tenant_id', $1, true)", [COMPANY_A]);
    const seen = await client.query(
      "select count(*)::int as rows from public.suppliers where name = 'Company B probe supplier'",
    );
    const own = await client.query(
      "select count(*)::int as rows from public.suppliers where org_id = $1",
      [COMPANY_B],
    );
    results.push({
      name: "company A cannot read company B rows",
      ok: seen.rows[0].rows === 0 && own.rows[0].rows === 0,
      detail: `${seen.rows[0].rows} of company B's rows visible to company A`,
    });
  } finally {
    await client.query("rollback");
  }

  // No company set: fail closed, see nothing.
  await client.query("begin");
  try {
    const none = await client.query("select count(*)::int as rows from public.products");
    results.push({
      name: "with no company set, reads see nothing",
      ok: none.rows[0].rows === 0,
      detail: `${none.rows[0].rows} rows visible with no tenant`,
    });
  } finally {
    await client.query("rollback");
  }
} finally {
  await client.end();
}

let failed = 0;
for (const result of results) {
  if (!result.ok) failed += 1;
  console.log(`${result.ok ? "PASS" : "FAIL"}  ${result.name}  (${result.detail})`);
}

if (failed > 0) {
  console.error(`\n${failed} check${failed === 1 ? "" : "s"} failed. Do not ship this database.`);
  process.exit(1);
}
console.log("\nTenant isolation holds on every check. Nothing was written.");
