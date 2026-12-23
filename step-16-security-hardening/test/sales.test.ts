import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { callTool } from "./helpers/mcp";
import { removeCompany, seedCompany } from "./helpers/seed";
import { signIn, type SignedIn } from "./helpers/sign-in";

// These tests call the sales tools through /mcp, against your real Neon dev
// branch (through the HYPERDRIVE binding, as stockroom_app), with the
// migrations applied. Without .env they are skipped.
//
// Two fresh companies sign in: `seeded` gets a copy of the demo data, `empty`
// gets nothing. Each test checks that a company sees its own rows and nobody
// else's. The seeded copy is deleted again afterwards.
// The owner role, for the test's own seeding and cleanup only. The tools
// themselves go through Hyperdrive as stockroom_app, like the deployed Worker.
const url = env.TEST_OWNER_DATABASE_URL;

let seeded: SignedIn;
let empty: SignedIn;

describe.skipIf(!url)("sales tools", () => {
  beforeAll(async () => {
    [seeded, empty] = await Promise.all([signIn("Seeded Co admin"), signIn("Empty Co admin")]);
    await seedCompany(url, seeded.orgId);
  });

  afterAll(async () => {
    if (seeded) await removeCompany(url, seeded.orgId);
  });

  it("describe_schema shows the tables, the company in every key, and only the caller's row counts", async () => {
    const res = await callTool(seeded.token, "describe_schema");
    const tables = res.result?.structuredContent?.tables as {
      name: string;
      rowsInYourCompany: number;
      primaryKey: string[];
      foreignKeys: { columns: string[]; references: string }[];
    }[];
    expect(tables.map((t) => t.name)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
    const orders = tables.find((t) => t.name === "orders")!;
    expect(orders.primaryKey).toEqual(["org_id", "order_number"]);
    expect(orders.foreignKeys).toEqual([{ columns: ["org_id", "customer_id"], references: "customers", referencedColumns: ["org_id", "customer_id"] }]);
    expect(orders.rowsInYourCompany).toBe(364);

    const forEmpty = await callTool(empty.token, "describe_schema", { table: "orders" });
    expect((forEmpty.result?.structuredContent?.tables as { rowsInYourCompany: number }[])[0]!.rowsInYourCompany).toBe(0);
  });

  it("answer_business_question answers from the caller's company only", async () => {
    const monthly = await callTool(seeded.token, "answer_business_question", { question: "monthly_revenue" });
    const months = monthly.result?.structuredContent?.rows as { month: string; revenue: number }[];
    expect(months).toHaveLength(12);
    expect(months[0]!.month).toBe("2025-12");

    const top = await callTool(seeded.token, "answer_business_question", { question: "top_products", limit: 3 });
    expect(top.result?.structuredContent?.rows).toHaveLength(3);

    const prices = await callTool(seeded.token, "answer_business_question", { question: "price_changes" });
    expect(prices.result?.structuredContent?.rows).toEqual([
      { product: "Power Bank 10000mAh", list_price: 26, lowest_paid: 24.5, highest_paid: 26, lines_at_another_price: expect.any(Number) },
    ]);

    // A company with no sales sees nothing: not the demo's rows, not the seeded company's.
    const none = await callTool(empty.token, "answer_business_question", { question: "top_customers" });
    expect(none.result?.structuredContent?.rows).toEqual([]);
  });

  it("keeps two companies' concurrent answers apart", async () => {
    const [a, b] = await Promise.all([
      callTool(seeded.token, "answer_business_question", { question: "average_order_value" }),
      callTool(empty.token, "answer_business_question", { question: "average_order_value" }),
    ]);
    expect(a.result?.structuredContent?.rows).toEqual([
      { orders: 364, revenue: 113605.25, average_order: expect.any(Number), smallest_order: expect.any(Number), largest_order: expect.any(Number) },
    ]);
    expect((b.result?.structuredContent?.rows as { orders: number }[])[0]!.orders).toBe(0);
  });

  it("compare_designs explains the customer with two cities", async () => {
    const res = await callTool(seeded.token, "compare_designs", { comparison: "customer_cities" });
    const differences = res.result?.structuredContent?.differences as string[];
    expect(differences.join("\n")).toContain("Harbor Street Mart: the spreadsheet says Austin and Round Rock");
    expect(res.result?.structuredContent?.anomaly).toContain("Update anomaly");

    const category = await callTool(seeded.token, "compare_designs", { comparison: "revenue_by_category" });
    expect((category.result?.structuredContent?.differences as string[]).at(-1)).toBe("Total revenue: 113605.25 in the spreadsheet, 113605.25 in the tables.");

    const forEmpty = await callTool(empty.token, "compare_designs", { comparison: "product_catalog" });
    expect((forEmpty.result?.structuredContent?.differences as string[])[0]).toContain("no sales data");
  });

  type Order = { order_number: string; order_date: string; customer: string; customer_email: string; lines: number; units: number; total: number };
  type OrdersPage = { orders: Order[]; total_matching: number; next_cursor: string | null };
  const listOrders = async (token: string, args: Record<string, unknown> = {}) =>
    (await callTool(token, "list_orders", args)).result?.structuredContent as OrdersPage;

  it("list_orders pages through every order exactly once, newest first", async () => {
    const first = await listOrders(seeded.token);
    expect(first.orders).toHaveLength(20);
    expect(first.total_matching).toBe(364);
    expect(first.orders[0]!.order_date).toBe("2026-11-29");
    expect(first.next_cursor).toEqual(expect.any(String));

    const seen: Order[] = [];
    let cursor: string | null = null;
    do {
      const page: OrdersPage = await listOrders(seeded.token, { limit: 50, ...(cursor ? { cursor } : {}) });
      seen.push(...page.orders);
      cursor = page.next_cursor;
    } while (cursor);

    expect(seen).toHaveLength(364);
    expect(new Set(seen.map((o) => o.order_number)).size).toBe(364);
    // Each order sorts after the one before it: date descending, then number descending.
    for (let i = 1; i < seen.length; i++) {
      const [a, b] = [seen[i - 1]!, seen[i]!];
      expect(a.order_date > b.order_date || (a.order_date === b.order_date && a.order_number > b.order_number)).toBe(true);
    }
  }, 60_000); // many pages, and from step 7 each request also reads the tenants catalog

  it("list_orders filters by date, customer and product", async () => {
    const november = await listOrders(seeded.token, { from: "2026-11-01", to: "2026-11-30", limit: 50 });
    expect(november.orders.length).toBeGreaterThan(0);
    expect(november.orders.every((o) => o.order_date >= "2026-11-01" && o.order_date <= "2026-11-30")).toBe(true);

    const byName = await listOrders(seeded.token, { customer: "harbor", limit: 50 });
    expect(byName.total_matching).toBeGreaterThan(0);
    expect(new Set(byName.orders.map((o) => o.customer))).toEqual(new Set(["Harbor Street Mart"]));
    const byEmail = await listOrders(seeded.token, { customer: "BUYING@harborstreetmart.example", limit: 1 });
    expect(byEmail.total_matching).toBe(byName.total_matching);

    const scanners = await listOrders(seeded.token, { product: "barcode", limit: 50 });
    const everything = await listOrders(seeded.token, { limit: 1 });
    expect(scanners.total_matching).toBeGreaterThan(0);
    expect(scanners.total_matching).toBeLessThan(everything.total_matching);

    // A % is matched literally, not as "anything".
    expect((await listOrders(seeded.token, { customer: "%%" })).total_matching).toBe(0);
  });

  it("list_orders refuses a cursor from another search, and a backwards date range", async () => {
    const first = await listOrders(seeded.token, { customer: "harbor", limit: 5 });
    const reused = await callTool(seeded.token, "list_orders", { customer: "lakeside", cursor: first.next_cursor });
    expect(reused.result?.isError).toBe(true);
    expect(reused.result?.content?.[0]?.text).toContain("doesn't belong to this search");

    const backwards = await callTool(seeded.token, "list_orders", { from: "2026-11-30", to: "2026-11-01" });
    expect(backwards.result?.isError).toBe(true);
    expect(backwards.result?.content?.[0]?.text).toContain("is after");
  });

  it("list_orders shows a company only its own orders", async () => {
    const none = await listOrders(empty.token);
    expect(none).toEqual({ orders: [], total_matching: 0, next_cursor: null });
  });

  type Summary = {
    groups: { label: string; detail: string | null; orders: number; units: number; revenue: number }[];
    groups_not_shown: number;
    totals: { orders: number; units: number; revenue: number };
  };
  const summarize = async (token: string, args: Record<string, unknown>) =>
    (await callTool(token, "get_sales_summary", args)).result?.structuredContent as Summary;
  const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100;

  it("get_sales_summary totals by month, oldest first, adding up to the whole", async () => {
    const months = await summarize(seeded.token, { group_by: "month" });
    expect(months.groups.map((g) => g.label)[0]).toBe("2025-12");
    expect(months.groups.at(-1)!.label).toBe("2026-11");
    expect(months.totals).toEqual({ orders: 364, units: expect.any(Number), revenue: 113605.25 });
    expect(sum(months.groups.map((g) => g.revenue))).toBe(113605.25);

    const latestThree = await summarize(seeded.token, { group_by: "month", limit: 3 });
    expect(latestThree.groups.map((g) => g.label)).toEqual(["2026-09", "2026-10", "2026-11"]);
    expect(latestThree.groups_not_shown).toBe(9);
  });

  it("get_sales_summary ranks products and customers, within a date range", async () => {
    const products = await summarize(seeded.token, { group_by: "product", limit: 50 });
    expect(products.groups).toHaveLength(16);
    expect(products.groups[0]!.revenue).toBeGreaterThanOrEqual(products.groups[1]!.revenue);
    expect(products.groups.find((g) => g.label === "Barcode Scanner")?.detail).toBe("Store Equipment");
    expect(sum(products.groups.map((g) => g.revenue))).toBe(113605.25);

    const top3 = await summarize(seeded.token, { group_by: "customer", from: "2026-11-01", to: "2026-11-30", limit: 3 });
    expect(top3.groups).toHaveLength(3);
    expect(top3.groups_not_shown).toBeGreaterThanOrEqual(0);
    expect(top3.totals.revenue).toBeLessThan(113605.25);
    expect(top3.groups[0]!.detail).toEqual(expect.any(String));

    const none = await summarize(empty.token, { group_by: "customer" });
    expect(none).toEqual({ group_by: "customer", groups: [], groups_not_shown: 0, totals: { orders: 0, units: 0, revenue: 0 } });
  });

  // The create_order tests come last: they add orders to the seeded company.
  type Created = { order_number: string; order_date: string; customer: string; items: { product: string; quantity: number; unit_price: number; line_total: number }[]; total: number };
  const createOrder = (token: string, args: Record<string, unknown>) => callTool(token, "create_order", args);

  it("create_order saves an order and its lines at today's list prices", async () => {
    const res = await createOrder(seeded.token, {
      customer: "BUYING@harborstreetmart.example",
      items: [
        { product: "Barcode Scanner", quantity: 2 },
        { product: "usb-c cable 1m", quantity: 10 },
      ],
    });
    expect(res.result?.isError).toBeFalsy();
    const order = res.result?.structuredContent as Created;
    expect(order).toMatchObject({
      order_number: "SO-00365",
      order_date: new Date().toISOString().slice(0, 10),
      customer: "Harbor Street Mart",
      total: 323,
    });
    expect(order.items).toEqual([
      { product: "Barcode Scanner", quantity: 2, unit_price: 129, line_total: 258 },
      { product: "USB-C Cable 1m", quantity: 10, unit_price: 6.5, line_total: 65 },
    ]);

    // It is the newest order now, and list_orders sees it straight away (no cache).
    const latest = await listOrders(seeded.token, { limit: 1 });
    expect(latest.total_matching).toBe(365);
    expect(latest.orders[0]).toMatchObject({ order_number: "SO-00365", lines: 2, units: 12, total: 323 });
  });

  it("create_order copies the price, so a later list price change leaves old orders alone", async () => {
    const setPrice = (price: number) =>
      withDb(url, (db) => db.query("update products set list_price = $2 where org_id = $1 and name = 'Barcode Scanner'", [seeded.orgId, price]));
    await setPrice(139);
    try {
      const res = await createOrder(seeded.token, { customer: "Harbor Street Mart", items: [{ product: "Barcode Scanner", quantity: 1 }] });
      expect((res.result?.structuredContent as Created).items[0]!.unit_price).toBe(139);
      // The order from the previous test still shows what was charged then.
      const earlier = await listOrders(seeded.token, { customer: "harbor", product: "barcode", limit: 2 });
      expect(earlier.orders.map((o) => o.total)).toEqual([139, 323]);
    } finally {
      await setPrice(129);
    }
  });

  it("create_order refuses bad input with a clear message, and saves nothing", async () => {
    const before = (await listOrders(seeded.token, { limit: 1 })).total_matching;
    const refusals: [Record<string, unknown>, RegExp][] = [
      [{ customer: "harbor street mart", items: [{ product: "Flux Capacitor", quantity: 1 }, { product: "Phone Case", quantity: 1 }] }, /No product named "Flux Capacitor"/],
      [{ customer: "nobody@example.com", items: [{ product: "Phone Case", quantity: 1 }] }, /No customer "nobody@example.com"/],
      [{ customer: "Harbor Street Mart", items: [{ product: "Phone Case", quantity: 1 }, { product: "phone case", quantity: 2 }] }, /only once/],
      [{ customer: "Harbor Street Mart", items: [{ product: "Phone Case", quantity: 0 }] }, /at least 1/],
      [{ customer: "Harbor Street Mart", items: [] }, /at least one item/],
      [{ customer: "Harbor Street Mart", items: [{ product: "Phone Case", quantity: 1 }], order_date: "2099-01-01" }, /in the future/],
    ];
    for (const [args, message] of refusals) {
      const res = await createOrder(seeded.token, args);
      expect(res.result?.isError, JSON.stringify(args)).toBe(true);
      expect(res.result?.content?.[0]?.text).toMatch(message);
    }
    expect((await listOrders(seeded.token, { limit: 1 })).total_matching).toBe(before);
  });

  it("create_order gives concurrent orders different numbers", async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => createOrder(seeded.token, { customer: "Harbor Street Mart", items: [{ product: "Phone Case", quantity: 1 }] })),
    );
    const numbers = results.map((r) => (r.result?.structuredContent as Created).order_number);
    expect(new Set(numbers).size).toBe(4);
  });

  it("create_order can't use another company's customers or products", async () => {
    // The empty company has no customers, so the seeded company's customer is "not found" for it.
    const res = await createOrder(empty.token, { customer: "Harbor Street Mart", items: [{ product: "Phone Case", quantity: 1 }] });
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toContain('No customer "Harbor Street Mart" in this company');
  });
});
