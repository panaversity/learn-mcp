// Demo sales data for one company, so the Step 19 dashboard has something to show.
//
//   DATABASE_URL  owner connection to the tenant's Neon database (never printed)
//   ORG_ID        the company (organization id) to seed
//
// Idempotent: fixed ids + ON CONFLICT DO NOTHING, so re-running never duplicates rows.
// Writes orders for the current month and the two before it, tenant-scoped exactly like the app:
// every statement runs in one transaction with app.tenant_id set (FORCE row-level security).
import pg from "pg";

const { Client } = pg;
const url = process.env.DATABASE_URL;
const org = process.env.ORG_ID;
if (!url) { console.error("DATABASE_URL not set (value not shown)"); process.exit(1); }
if (!org) { console.error("ORG_ID not set"); process.exit(1); }

const categories = [
  ["cat-books", "Books"],
  ["cat-hardware", "Hardware"],
  ["cat-accessories", "Accessories"],
];
const customers = [
  ["cust-demo-1", "Ada Lovelace", "ada@example.com", "London"],
  ["cust-demo-2", "Grace Hopper", "grace@example.com", "New York"],
  ["cust-demo-3", "Alan Turing", "alan@example.com", "Manchester"],
  ["cust-demo-4", "Katherine Johnson", "katherine@example.com", "Houston"],
];
const products = [
  ["prod-demo-1", "Pragmatic Programmer", "cat-books", 39.99, "A practical software-craftsmanship book."],
  ["prod-demo-2", "Mechanical Keyboard", "cat-hardware", 89.5, "A durable tactile keyboard for daily typing."],
  ["prod-demo-3", "USB-C Hub", "cat-hardware", 49.9, "Seven-port hub for laptops and monitors."],
  ["prod-demo-4", "Noise-Cancelling Headphones", "cat-hardware", 149.0, "Over-ear headphones that quiet an open office."],
  ["prod-demo-5", "Standing Desk Mat", "cat-accessories", 59.0, "A cushioned mat for standing desks."],
];

// One order per listed day, rotating customers and picking 1-3 products, for three months.
function monthPlan(now) {
  const plan = [];
  const dayCap = now.getUTCDate(); // current month: never seed orders in the future
  for (let offset = 2; offset >= 0; offset--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const days = [2, 5, 9, 12, 18, 25].filter((day) => offset > 0 || day <= dayCap);
    if (offset === 0 && days.at(-1) !== dayCap) days.push(dayCap);
    days.forEach((day, i) => {
      const customer = customers[(day + i) % customers.length][0];
      const picks = products.filter((_, j) => (day + j) % 3 === 0).slice(0, 3);
      plan.push({
        orderId: `demo-${ym}-${String(day).padStart(2, "0")}-${i + 1}`,
        orderedAt: `${ym}-${String(day).padStart(2, "0")}T10:00:00Z`,
        customerId: customer,
        items: picks.map(([productId, , , price], line) => ({ lineNo: line + 1, productId, quantity: 1 + ((day + line) % 4), unitPrice: price })),
      });
    });
  }
  return plan;
}

const client = new Client({ connectionString: url });
client.on("error", () => {});
await client.connect();
try {
  await client.query("BEGIN");
  await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [org]);

  for (const [id, name] of categories) {
    await client.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [org, id, name]);
  }
  for (const [id, name, email, city] of customers) {
    await client.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [org, id, name, email, city]);
  }
  for (const [id, name, categoryId, price, description] of products) {
    await client.query(`INSERT INTO products (org_id, product_id, name, category_id, unit_price, description) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [org, id, name, categoryId, price, description]);
  }

  let orders = 0, lines = 0;
  for (const o of monthPlan(new Date())) {
    const ins = await client.query(`INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [org, o.orderId, o.customerId, o.orderedAt]);
    if (ins.rowCount === 0) continue; // already seeded
    orders++;
    for (const item of o.items) {
      await client.query(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [org, o.orderId, item.lineNo, item.productId, item.quantity, item.unitPrice]);
      lines++;
    }
  }
  await client.query("COMMIT");
  console.log(`seeded ${org}: ${orders} new order(s), ${lines} line(s) (existing rows untouched)`);
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("seed failed:", String(err.message ?? err));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
