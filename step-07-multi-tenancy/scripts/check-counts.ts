import { createPostgresClient } from "../src/postgres.ts";

const databaseUrl = process.env.DATABASE_URL;
const orgId = process.env.SEED_ORG_ID?.trim();
if (!databaseUrl) throw new Error("Set DATABASE_URL before running check-counts.");

const host = new URL(databaseUrl).host;
const client = createPostgresClient(databaseUrl, "Check counts");
let connected = false;
try {
  await client.connect();
  connected = true;

  const queryCount = async (tenantId: string) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const res = await client.query<{ customers: number; products: number; orders: number }>(
        `SELECT
           (SELECT count(*)::int FROM public.customers WHERE org_id = $1) AS customers,
           (SELECT count(*)::int FROM public.products WHERE org_id = $1) AS products,
           (SELECT count(*)::int FROM public.orders WHERE org_id = $1) AS orders`,
        [tenantId]
      );
      await client.query("COMMIT");
      return res.rows[0]!;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  };

  console.log("Neon host:", host);
  console.log("demo-stockroom:", await queryCount("demo-stockroom"));
  if (orgId) {
    console.log(`${orgId}:`, await queryCount(orgId));
  }
} finally {
  if (connected) {
    await client.end().catch(() => undefined);
  }
}
