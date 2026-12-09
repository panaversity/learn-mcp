import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { callTool } from "./helpers/mcp";
import { signIn, type SignedIn } from "./helpers/sign-in";

// These tests call the three sales tools through /mcp, against your real Neon
// dev branch (DATABASE_URL in .dev.vars), with migrations 0001 to 0004 applied.
// Without DATABASE_URL they are skipped.
//
// Two fresh companies sign in: `seeded` gets a copy of the demo data, `empty`
// gets nothing. Each test checks that a company sees its own rows and nobody
// else's. The seeded copy is deleted again afterwards.
const url = env.DATABASE_URL;
const TABLES_PARENT_FIRST = ["categories", "products", "customers", "orders", "order_items"] as const;
const COLUMNS: Record<(typeof TABLES_PARENT_FIRST)[number], string> = {
  categories: "category_id, name",
  products: "product_id, category_id, name, list_price",
  customers: "customer_id, name, email, city",
  orders: "order_number, customer_id, order_date",
  order_items: "order_number, product_id, quantity, unit_price",
};

let seeded: SignedIn;
let empty: SignedIn;

describe.skipIf(!url)("sales tools", () => {
  beforeAll(async () => {
    [seeded, empty] = await Promise.all([signIn("Seeded Co admin"), signIn("Empty Co admin")]);
    // The same copy as scripts/seed-company.mjs, for the seeded test company.
    await withDb(url, async (db) => {
      for (const table of TABLES_PARENT_FIRST) {
        await db.query(
          `insert into ${table} (org_id, ${COLUMNS[table]}) overriding system value
           select $1, ${COLUMNS[table]} from ${table} where org_id = 'demo'`,
          [seeded.orgId],
        );
      }
    });
  });

  afterAll(async () => {
    if (!seeded) return;
    await withDb(url, async (db) => {
      for (const table of [...TABLES_PARENT_FIRST].reverse()) {
        await db.query(`delete from ${table} where org_id = $1`, [seeded.orgId]);
      }
    });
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
});
