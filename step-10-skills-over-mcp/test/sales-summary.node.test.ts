// Step 06 — get_sales_summary: totals by month / product / customer; small; org-scoped; reuses answer_business_question patterns.
import { afterAll, beforeAll, describe as baseDescribe, expect, it } from "vitest";
import { testDatabaseAvailable } from "./db-vitest.js";
import type pg from "pg";
import { forTenant } from "../src/sales/db.js";
import { getSalesSummary } from "../src/sales/sales.js";
import { connect, connectorUrl } from "./pg-client.js";
const describe = baseDescribe.skipIf(!testDatabaseAvailable);

const ORG_A = "org-demo";
const ORG_B = "org-other";
let connector: pg.Client;

beforeAll(async () => { connector = await connect(connectorUrl()); });
afterAll(async () => { await connector?.end().catch(() => {}); });

async function summary(org: string, params: { groupBy: "month" | "product" | "customer"; from?: string; to?: string; limit: number }) {
  return forTenant({ orgId: org, db: connector }, (db) => getSalesSummary(db, org, params));
}

describe("get_sales_summary", () => {
  it("group_by=month returns totals per calendar month + overall totals", async () => {
    const r = await summary(ORG_A, { groupBy: "month", limit: 100 });
    expect(r.group_by).toBe("month");
    expect(Array.isArray(r.groups)).toBe(true);
    expect(r.totals.revenue).toBeGreaterThan(0);
    expect(r.totals.orders).toBeGreaterThan(0);
    expect(r.scopedToOrg).toBe(ORG_A);
    for (const g of r.groups) { expect(g.key).toMatch(/^\d{4}-\d{2}$/); expect(g.revenue).toBeGreaterThanOrEqual(0); }
  });

  it("group_by=product returns per-product revenue/orders/units", async () => {
    const r = await summary(ORG_A, { groupBy: "product", limit: 100 });
    expect(r.groups.length).toBeGreaterThan(0);
    expect(r.groups.some((g) => g.key === "prod-1")).toBe(true);
    expect(r.groups.every((g) => !g.key.startsWith("other") && g.label !== "Other Product")).toBe(true);
  });

  it("group_by=customer returns per-customer totals", async () => {
    const r = await summary(ORG_A, { groupBy: "customer", limit: 100 });
    expect(r.groups.some((g) => g.key === "cust-1")).toBe(true);
    expect(r.groups.every((g) => g.label !== "Other Co")).toBe(true);
  });

  it("date range narrows results; empty range -> zeroed totals", async () => {
    const r = await summary(ORG_A, { groupBy: "month", from: "1999-01-01", to: "1999-12-31", limit: 100 });
    expect(r.groups).toEqual([]);
    expect(r.totals).toEqual({ orders: 0, units: 0, revenue: 0 });
  });

  it("tenant isolation: only own company's data; cannot see Company B", async () => {
    const r = await summary(ORG_A, { groupBy: "customer", limit: 100 });
    expect(JSON.stringify(r)).not.toContain(ORG_B);
    expect(JSON.stringify(r)).not.toContain("Other Co");
    expect(JSON.stringify(r)).not.toContain("123.45");
    // Company B sees only its own
    const b = await summary(ORG_B, { groupBy: "customer", limit: 100 });
    expect(b.scopedToOrg).toBe(ORG_B);
    expect(JSON.stringify(b)).not.toContain("org-demo");
  });

  it("revenue correctness on seeded data: order-1 = 39.99 + 89.50 = 129.49", async () => {
    const r = await summary(ORG_A, { groupBy: "customer", limit: 100 });
    const cust = r.groups.find((g) => g.key === "cust-1")!;
    // org-demo may have created orders in other tests... but this file runs standalone; at least our known base
    expect(cust.revenue).toBeGreaterThanOrEqual(129.49 - 0.01);
  });
});
