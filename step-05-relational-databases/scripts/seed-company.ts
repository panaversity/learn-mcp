import { createPostgresClient } from "../src/postgres.ts";

const orgId = process.env.SEED_ORG_ID?.trim();
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Set DATABASE_URL in .dev.vars before seeding.");
if (!orgId) throw new Error("Set SEED_ORG_ID to the organization ID from your signed-in company.");
if (orgId === "demo-stockroom") throw new Error("SEED_ORG_ID must be your company, not demo-stockroom.");

const client = createPostgresClient(databaseUrl, "Company seed");
let connected = false;
try {
  await client.connect();
  connected = true;
  await client.query("BEGIN");
  try {
    await client.query(
      `INSERT INTO staging.flat_sales
         (org_id, order_id, order_date, customer_name, customer_email, customer_city,
          product_name, category_name, quantity, unit_price)
       SELECT $1, source.order_id, source.order_date, source.customer_name, source.customer_email,
              source.customer_city, source.product_name, source.category_name, source.quantity, source.unit_price
       FROM staging.flat_sales AS source
       WHERE source.org_id = 'demo-stockroom'
         AND NOT EXISTS (SELECT 1 FROM staging.flat_sales existing WHERE existing.org_id=$1 AND existing.order_id=source.order_id)`, [orgId]);
    await client.query(
      `INSERT INTO normalization.sales_1nf
       SELECT $1, order_id, order_date, line_number, customer_name, customer_email, customer_city,
              product_name, category_name, quantity, unit_price
       FROM normalization.sales_1nf WHERE org_id='demo-stockroom'
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`, [orgId]);
    await client.query(
      `INSERT INTO normalization.orders_2nf
       SELECT $1, order_id, order_date, customer_email, customer_name, customer_city
       FROM normalization.orders_2nf WHERE org_id='demo-stockroom'
       ON CONFLICT (org_id, order_id) DO NOTHING`, [orgId]);
    await client.query(
      `INSERT INTO normalization.products_2nf
       SELECT $1, product_name, category_name FROM normalization.products_2nf WHERE org_id='demo-stockroom'
       ON CONFLICT (org_id, product_name) DO NOTHING`, [orgId]);
    await client.query(
      `INSERT INTO normalization.order_items_2nf
       SELECT $1, order_id, line_number, product_name, quantity, unit_price
       FROM normalization.order_items_2nf WHERE org_id='demo-stockroom'
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`, [orgId]);
    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, full_name, email, city)
       SELECT $1, customer_id, full_name, email, city FROM public.customers WHERE org_id = 'demo-stockroom'
       ON CONFLICT (org_id, customer_id) DO NOTHING`, [orgId]);
    await client.query(
      `INSERT INTO public.categories (org_id, category_id, name)
       SELECT $1, category_id, name FROM public.categories WHERE org_id = 'demo-stockroom'
       ON CONFLICT (org_id, category_id) DO NOTHING`, [orgId]);
    await client.query(
      `INSERT INTO public.products (org_id, product_id, category_id, name, current_price)
       SELECT $1, product_id, category_id, name, current_price FROM public.products WHERE org_id = 'demo-stockroom'
       ON CONFLICT (org_id, product_id) DO NOTHING`, [orgId]);
    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
       SELECT $1, order_id, customer_id, ordered_at FROM public.orders WHERE org_id = 'demo-stockroom'
       ON CONFLICT (org_id, order_id) DO NOTHING`, [orgId]);
    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
       SELECT $1, order_id, line_number, product_id, quantity, unit_price FROM public.order_items WHERE org_id = 'demo-stockroom'
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`, [orgId]);
    await client.query("COMMIT");
    console.log(`Copied demo sales into company ${orgId}. Existing rows were left intact.`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
} finally {
  if (connected) {
    await client.end().catch((error: Error) => {
      console.error(`Company seed PostgreSQL client close error: ${error.message}`);
    });
  }
}
