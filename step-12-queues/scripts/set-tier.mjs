// Moves a company between tiers in the tenants catalog (migration 0007), which
// the tenant router reads on every request. Run as the OWNER role: the Worker
// can read its own row but can never change it.
//
//   npm run tenant:set-tier -- <company id> dedicated enterprise   its own database (binding HYPERDRIVE_ENTERPRISE)
//   npm run tenant:set-tier -- <company id> shared                 back to the shared database
//   npm run tenant:set-tier -- --list                              show every non-shared company
//
// Add --production for the production branch.
//
// This only changes WHERE the router sends the company's queries. It doesn't
// copy any rows: seed or copy the company's data into the target database
// first (npm run db:seed -- <company id> --db=enterprise), then switch, then
// delete its rows from the old database and check none are left (TENANCY.md).
// The deployed Worker must also have the target's Hyperdrive binding, or the
// company's requests are refused (503) rather than sent anywhere else.
import pg from "pg";
import { bindingFor, ownerDatabaseUrl, production } from "./owner-env.mjs";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const list = process.argv.includes("--list");
const [orgId, tier, dbName] = args;

if (!list && (!orgId || !["shared", "dedicated"].includes(tier) || (tier === "dedicated") !== Boolean(dbName))) {
  console.error("Usage: npm run tenant:set-tier -- <company id> dedicated <database name>\n       npm run tenant:set-tier -- <company id> shared");
  process.exit(1);
}
if (dbName && !/^[a-z][a-z0-9]*$/.test(dbName)) {
  console.error(`${dbName}: use the short lowercase database name, e.g. enterprise.`);
  process.exit(1);
}

// The catalog lives in the shared database only.
const db = new pg.Client({ connectionString: ownerDatabaseUrl("shared") });
await db.connect();
try {
  if (!list) {
    if (tier === "shared") {
      // No row means shared, so moving back is a delete.
      await db.query("delete from tenants where org_id = $1", [orgId]);
    } else {
      await db.query(
        `insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', $2)
         on conflict (org_id) do update set tier = excluded.tier, database_binding = excluded.database_binding, updated_at = now()`,
        [orgId, bindingFor(dbName)],
      );
    }
    console.log(`Company ${orgId} is now on the ${tier} tier${dbName ? ` (${bindingFor(dbName)})` : ""}${production ? " in production" : ""}.`);
  }
  const { rows } = await db.query("select org_id, tier, database_binding, updated_at from tenants order by org_id");
  console.log(rows.length ? rows.map((r) => `  ${r.org_id}  ${r.tier}  ${r.database_binding}`).join("\n") : "  (every company is on the shared tier)");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
