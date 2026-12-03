// Seeds a handful of categories, suppliers, products and one purchase
// order directly into your own signed-in company, so Stockroom's
// tools have something real to show when you connect from Claude or
// ChatGPT. Run once, from your terminal:
//
//   npm run seed -- <your-org-id>
//
// Find <your-org-id> with:
//   npx wrangler d1 execute learn-mcp-step-21-auth --remote --command
//     "select user.email, member.organizationId from member join user on user.id = member.userId"
//
// Safe to re-run: it checks whether your company already has
// suppliers before inserting anything, so running it twice is a
// no-op, not a duplicate-data mess.
import { existsSync } from "node:fs";
import { Client } from "pg";

if (existsSync(".dev.vars")) {
  process.loadEnvFile(".dev.vars");
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set. Add it to .dev.vars first.");
  process.exit(1);
}

const targetOrgId = process.argv[2];
if (!targetOrgId) {
  console.error("Usage: npm run seed -- <your-org-id>");
  process.exit(1);
}

async function main() {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    // Row-level security (src/db.ts's forTenant) requires app.tenant_id to
    // be set before every read and write, including the "already seeded"
    // check below - without it, RLS's USING clause hides every row (the
    // check always reads back empty, defeating the "safe to re-run" claim)
    // and every WITH CHECK clause rejects an insert ("new row violates
    // row-level security policy"). This script holds one connection for
    // its whole run, so setting it once at the session level (is_local:
    // false) is enough - unlike the server's pooled connections, where
    // forTenant scopes it per transaction to avoid leaking context across
    // a pooled connection reused by another tenant's request.
    await client.query("select set_config('app.tenant_id', $1, false)", [targetOrgId]);

    const existing = await client.query("select 1 from suppliers where org_id = $1 limit 1", [targetOrgId]);
    if (existing.rows.length > 0) {
      console.log(`Company ${targetOrgId} already has data. Nothing to do.`);
      return;
    }

    await client.query("begin");
    try {
      await client.query(
        "insert into categories (org_id, name) values ($1, 'Fasteners'), ($1, 'Plumbing'), ($1, 'Electrical')",
        [targetOrgId],
      );

      await client.query(
        "insert into suppliers (org_id, name, lead_time_days) values ($1, 'Acme Supply Co', 7), ($1, 'Northbridge Distributors', 3)",
        [targetOrgId],
      );
      const suppliers = await client.query<{ supplier_id: string; name: string }>(
        "select supplier_id, name from suppliers where org_id = $1",
        [targetOrgId],
      );
      const acmeId = suppliers.rows.find((s) => s.name === "Acme Supply Co")!.supplier_id;

      const categories = await client.query<{ category_id: string; name: string }>(
        "select category_id, name from categories where org_id = $1",
        [targetOrgId],
      );
      const fastenersId = categories.rows.find((c) => c.name === "Fasteners")!.category_id;
      const plumbingId = categories.rows.find((c) => c.name === "Plumbing")!.category_id;
      const electricalId = categories.rows.find((c) => c.name === "Electrical")!.category_id;

      await client.query(
        `insert into products (org_id, sku, name, description, category_id, supplier_id, unit_cost, reorder_point, reorder_quantity)
         values
           ($1, 'SKU-001', 'Lug nuts (box of 20)', 'Standard lug nuts for passenger vehicle wheels.', $2, $3, 8.50, 20, 50),
           ($1, 'SKU-002', 'Pipe sealant tape', 'PTFE thread seal tape for patching a leaky pipe joint.', $4, $3, 2.00, 30, 100),
           ($1, 'SKU-003', 'USB-C charging cable', 'A cable for charging a phone or small device.', $5, $3, 4.25, 15, 40)`,
        [targetOrgId, fastenersId, acmeId, plumbingId, electricalId],
      );

      const products = await client.query<{ product_id: string }>(
        "select product_id from products where org_id = $1 and sku = 'SKU-001'",
        [targetOrgId],
      );
      await client.query("insert into stock_movements (org_id, product_id, quantity_delta, reason) values ($1, $2, 15, 'receipt')", [
        targetOrgId,
        products.rows[0]!.product_id,
      ]);

      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }

    console.log(`Seeded ${targetOrgId} with sample categories, suppliers and products.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
