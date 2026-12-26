import { createPostgresClient } from "../src/postgres.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL in .dev.vars before running the demo.");

const client = createPostgresClient(databaseUrl, "Anomaly demo");
let connected = false;
try {
  await client.connect();
  connected = true;

  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", ["demo-stockroom"]);

    const totals = await client.query(`
      SELECT (SELECT count(*) FROM staging.flat_sales WHERE org_id = 'demo-stockroom')::int AS flat_rows,
             (SELECT count(*) FROM normalization.sales_1nf WHERE org_id = 'demo-stockroom')::int AS one_nf_rows,
             (SELECT count(*) FROM public.customers WHERE org_id = 'demo-stockroom')::int AS customers,
             (SELECT count(*) FROM public.categories WHERE org_id = 'demo-stockroom')::int AS categories,
             (SELECT count(*) FROM public.products WHERE org_id = 'demo-stockroom')::int AS products,
             (SELECT count(*) FROM public.orders WHERE org_id = 'demo-stockroom')::int AS orders,
             (SELECT count(*) FROM public.order_items WHERE org_id = 'demo-stockroom')::int AS order_items
    `);
    console.log("Row counts:", totals.rows[0]);

    const duplicateCustomer = await client.query<{ customer_email: string; rows: number }>(`
      SELECT customer_email, count(*)::int AS rows
      FROM staging.flat_sales
      WHERE org_id = 'demo-stockroom'
      GROUP BY customer_email
      HAVING count(*) > 1
      ORDER BY customer_email
      LIMIT 1
    `);
    const email = duplicateCustomer.rows[0]?.customer_email;
    if (!email) throw new Error("No repeated customer found for update-anomaly demo.");
    await client.query(
      `UPDATE staging.flat_sales SET customer_city = 'Test correction' WHERE source_row = (
         SELECT min(source_row) FROM staging.flat_sales WHERE org_id = 'demo-stockroom' AND customer_email = $1
       )`, [email]);
    const inconsistent = await client.query(
      "SELECT count(DISTINCT customer_city)::int AS city_versions FROM staging.flat_sales WHERE customer_email = $1",
      [email]);
    console.log("Update anomaly: correcting one repeated row creates city_versions =", inconsistent.rows[0].city_versions);

    await client.query("SAVEPOINT insert_anomaly");
    try {
      await client.query(`
        INSERT INTO staging.flat_sales (customer_name, customer_email, customer_city)
        VALUES ('Insert-only prospect', 'prospect@example.test', 'Karachi')
      `);
      throw new Error("The expected insert anomaly did not occur.");
    } catch (error) {
      if ((error as { code?: string }).code !== "23502") throw error;
      await client.query("ROLLBACK TO SAVEPOINT insert_anomaly");
      console.log("Insert anomaly: customer-only insert is rejected (SQLSTATE 23502) because order/product columns are mandatory.");
    }

    const testEmail = "delete-anomaly-demo@example.test";
    await client.query(`
      INSERT INTO staging.flat_sales
        (org_id, order_id, order_date, customer_name, customer_email, customer_city,
         product_name, category_name, quantity, unit_price)
      VALUES ('demo-stockroom', 'SO-DELETE-DEMO', DATE '2025-12-31', 'Delete Demo Buyer', $1, 'Lahore',
              'Thermal Label Roll', 'Labels', '1', '12.50')
    `, [testEmail]);
    await client.query("DELETE FROM staging.flat_sales WHERE org_id = 'demo-stockroom' AND order_id = 'SO-DELETE-DEMO'");
    const lostCustomer = await client.query(
      "SELECT count(*)::int AS remaining_customer_rows FROM staging.flat_sales WHERE customer_email = $1",
      [testEmail]);
    console.log("Delete anomaly: deleting the buyer's only order leaves customer rows =", lostCustomer.rows[0].remaining_customer_rows);
  } finally {
    await client.query("ROLLBACK");
  }
} finally {
  if (connected) {
    await client.end().catch((error: Error) => {
      console.error(`Anomaly demo PostgreSQL client close error: ${error.name || "Error"}`);
    });
  }
}
