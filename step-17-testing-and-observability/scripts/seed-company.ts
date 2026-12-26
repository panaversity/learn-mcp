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

  // Because FORCE ROW LEVEL SECURITY applies to the table owner too, read demo-stockroom
  // under its own tenant context first, then insert under the target company's tenant context.
  await client.query("BEGIN");
  let demoData: {
    flatSales: Record<string, unknown>[];
    sales1nf: Record<string, unknown>[];
    orders2nf: Record<string, unknown>[];
    products2nf: Record<string, unknown>[];
    orderItems2nf: Record<string, unknown>[];
    customers: Record<string, unknown>[];
    categories: Record<string, unknown>[];
    products: Record<string, unknown>[];
    orders: Record<string, unknown>[];
    orderItems: Record<string, unknown>[];
  };
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", ["demo-stockroom"]);
    const [
      flatSales,
      sales1nf,
      orders2nf,
      products2nf,
      orderItems2nf,
      customers,
      categories,
      products,
      orders,
      orderItems
    ] = await Promise.all([
      client.query("SELECT order_id, order_date::text AS order_date, customer_name, customer_email, customer_city, product_name, category_name, quantity, unit_price FROM staging.flat_sales WHERE org_id = 'demo-stockroom'"),
      client.query("SELECT order_id, order_date::text AS order_date, line_number, customer_name, customer_email, customer_city, product_name, category_name, quantity, unit_price FROM normalization.sales_1nf WHERE org_id = 'demo-stockroom'"),
      client.query("SELECT order_id, order_date::text AS order_date, customer_email, customer_name, customer_city FROM normalization.orders_2nf WHERE org_id = 'demo-stockroom'"),
      client.query("SELECT product_name, category_name FROM normalization.products_2nf WHERE org_id = 'demo-stockroom'"),
      client.query("SELECT order_id, line_number, product_name, quantity, unit_price FROM normalization.order_items_2nf WHERE org_id = 'demo-stockroom'"),
      client.query("SELECT customer_id, full_name, email, city FROM public.customers WHERE org_id = 'demo-stockroom'"),
      client.query("SELECT category_id, name FROM public.categories WHERE org_id = 'demo-stockroom'"),
      client.query("SELECT product_id, category_id, name, current_price FROM public.products WHERE org_id = 'demo-stockroom'"),
      client.query("SELECT order_id, customer_id, ordered_at::text AS ordered_at FROM public.orders WHERE org_id = 'demo-stockroom'"),
      client.query("SELECT order_id, line_number, product_id, quantity, unit_price FROM public.order_items WHERE org_id = 'demo-stockroom'")
    ]);
    demoData = {
      flatSales: flatSales.rows,
      sales1nf: sales1nf.rows,
      orders2nf: orders2nf.rows,
      products2nf: products2nf.rows,
      orderItems2nf: orderItems2nf.rows,
      customers: customers.rows,
      categories: categories.rows,
      products: products.rows,
      orders: orders.rows,
      orderItems: orderItems.rows
    };
    await client.query("COMMIT");
    if (demoData.orders.length === 0) {
      throw new Error(`No demo-stockroom orders found on host ${new URL(databaseUrl).host}. Confirm this branch was created from the step-06 branch (not main).`);
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }

  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query(
      `INSERT INTO staging.flat_sales
         (org_id, order_id, order_date, customer_name, customer_email, customer_city,
          product_name, category_name, quantity, unit_price)
       SELECT $1, r.order_id, r.order_date, r.customer_name, r.customer_email, r.customer_city,
              r.product_name, r.category_name, r.quantity, r.unit_price
       FROM json_to_recordset($2::json) AS r(
         order_id text, order_date date, customer_name text, customer_email text, customer_city text,
         product_name text, category_name text, quantity text, unit_price text
       )
       WHERE NOT EXISTS (SELECT 1 FROM staging.flat_sales existing WHERE existing.org_id=$1 AND existing.order_id=r.order_id)`,
      [orgId, JSON.stringify(demoData.flatSales)]
    );
    await client.query(
      `INSERT INTO normalization.sales_1nf
       SELECT $1, r.order_id, r.order_date, r.line_number, r.customer_name, r.customer_email,
              r.customer_city, r.product_name, r.category_name, r.quantity, r.unit_price
       FROM json_to_recordset($2::json) AS r(
         order_id text, order_date date, line_number smallint, customer_name text, customer_email text,
         customer_city text, product_name text, category_name text, quantity integer, unit_price numeric(12,2)
       )
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
      [orgId, JSON.stringify(demoData.sales1nf)]
    );
    await client.query(
      `INSERT INTO normalization.orders_2nf
       SELECT $1, r.order_id, r.order_date, r.customer_email, r.customer_name, r.customer_city
       FROM json_to_recordset($2::json) AS r(
         order_id text, order_date date, customer_email text, customer_name text, customer_city text
       )
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [orgId, JSON.stringify(demoData.orders2nf)]
    );
    await client.query(
      `INSERT INTO normalization.products_2nf
       SELECT $1, r.product_name, r.category_name
       FROM json_to_recordset($2::json) AS r(product_name text, category_name text)
       ON CONFLICT (org_id, product_name) DO NOTHING`,
      [orgId, JSON.stringify(demoData.products2nf)]
    );
    await client.query(
      `INSERT INTO normalization.order_items_2nf
       SELECT $1, r.order_id, r.line_number, r.product_name, r.quantity, r.unit_price
       FROM json_to_recordset($2::json) AS r(
         order_id text, line_number smallint, product_name text, quantity integer, unit_price numeric(12,2)
       )
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
      [orgId, JSON.stringify(demoData.orderItems2nf)]
    );
    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, full_name, email, city)
       SELECT $1, r.customer_id, r.full_name, r.email, r.city
       FROM json_to_recordset($2::json) AS r(customer_id text, full_name text, email text, city text)
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [orgId, JSON.stringify(demoData.customers)]
    );
    await client.query(
      `INSERT INTO public.categories (org_id, category_id, name)
       SELECT $1, r.category_id, r.name
       FROM json_to_recordset($2::json) AS r(category_id text, name text)
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [orgId, JSON.stringify(demoData.categories)]
    );
    await client.query(
      `INSERT INTO public.products (org_id, product_id, category_id, name, current_price)
       SELECT $1, r.product_id, r.category_id, r.name, r.current_price
       FROM json_to_recordset($2::json) AS r(
         product_id text, category_id text, name text, current_price numeric(12,2)
       )
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [orgId, JSON.stringify(demoData.products)]
    );
    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, ordered_at)
       SELECT $1, r.order_id, r.customer_id, r.ordered_at
       FROM json_to_recordset($2::json) AS r(order_id text, customer_id text, ordered_at date)
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [orgId, JSON.stringify(demoData.orders)]
    );
    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
       SELECT $1, r.order_id, r.line_number, r.product_id, r.quantity, r.unit_price
       FROM json_to_recordset($2::json) AS r(
         order_id text, line_number smallint, product_id text, quantity integer, unit_price numeric(12,2)
       )
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
      [orgId, JSON.stringify(demoData.orderItems)]
    );
    const countAfter = await client.query<{ orders: number }>(
      "SELECT count(*)::int AS orders FROM public.orders WHERE org_id = $1",
      [orgId]
    );
    await client.query("COMMIT");
    console.log(
      `Copied demo sales into company ${orgId} on ${new URL(databaseUrl).host}. ` +
      `Orders for ${orgId}: ${countAfter.rows[0]?.orders ?? 0}.`
    );
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
} finally {
  if (connected) {
    await client.end().catch((error: Error) => {
      console.error(`Company seed PostgreSQL client close error: ${error.name || "Error"}`);
    });
  }
}
