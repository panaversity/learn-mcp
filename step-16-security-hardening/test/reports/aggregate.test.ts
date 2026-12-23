import { describe, expect, it } from "vitest";
import { mergePages, monthsIn, TOP_N, type Bucket, type PageTotals } from "../../src/reports/aggregate";
import { needsConfirmation, oneYearAfter, reportParamsSchema } from "../../src/reports/params";

// Step 13: the pure parts of the sales report Workflow. No database needed.

const b = (key: string, label: string, orders: number, units: number, revenue_cents: number, detail: string | null = null): Bucket => ({ key, label, detail, orders, units, revenue_cents });

function page(months: Bucket[], products: Bucket[], customers: Bucket[]): PageTotals {
  return {
    orders: months.reduce((n, m) => n + m.orders, 0),
    units: months.reduce((n, m) => n + m.units, 0),
    revenue_cents: months.reduce((n, m) => n + m.revenue_cents, 0),
    months,
    products,
    customers,
  };
}

const PERIOD = { from: "2026-01-01", to: "2026-03-31" };

describe("mergePages", () => {
  const p1 = page([b("2026-01", "2026-01", 2, 5, 10_010)], [b("1", "Scanner", 2, 3, 9_000, "Hardware"), b("2", "Cable", 1, 2, 1_010, "Cables")], [b("7", "Harbor Mart", 2, 5, 10_010, "Leeds")]);
  const p2 = page([b("2026-01", "2026-01", 1, 1, 20), b("2026-03", "2026-03", 1, 4, 3_000)], [b("2", "Cable", 2, 5, 3_020, "Cables")], [b("8", "Bay Stores", 2, 5, 3_020, "York")]);

  it("adds pages together by month, product and customer, in cents, with every month of the period", () => {
    const report = mergePages([p1, p2], PERIOD);
    expect(report.totals).toEqual({ orders: 4, units: 10, revenue: 130.3 });
    expect(report.by_month).toEqual([
      { month: "2026-01", orders: 3, units: 6, revenue: 100.3 },
      { month: "2026-02", orders: 0, units: 0, revenue: 0 },
      { month: "2026-03", orders: 1, units: 4, revenue: 30 },
    ]);
    expect(report.top_products).toEqual([
      { label: "Scanner", detail: "Hardware", orders: 2, units: 3, revenue: 90 },
      { label: "Cable", detail: "Cables", orders: 3, units: 7, revenue: 40.3 },
    ]);
    expect(report.top_customers.map((c) => c.label)).toEqual(["Harbor Mart", "Bay Stores"]);
    expect(report.other_products).toEqual({ count: 0, units: 0, revenue: 0 });
  });

  it("gives the same report whatever order the pages come in, so compute-totals is safe to repeat", () => {
    expect(mergePages([p2, p1], PERIOD)).toEqual(mergePages([p1, p2], PERIOD));
    expect(mergePages([p1, p2], PERIOD)).toEqual(mergePages([p1, p2], PERIOD));
  });

  it("doesn't change the pages it was given (they are Cloudflare's saved step results)", () => {
    const before = structuredClone([p1, p2]);
    mergePages([p1, p2], PERIOD);
    expect([p1, p2]).toEqual(before);
  });

  it(`keeps the top ${TOP_N} and adds up everyone else`, () => {
    const many = Array.from({ length: TOP_N + 5 }, (_, i) => b(String(i), `Customer ${String(i).padStart(2, "0")}`, 1, 1, (i + 1) * 100));
    const report = mergePages([page([b("2026-02", "2026-02", 25, 25, 32_500)], [], many)], PERIOD);
    expect(report.top_customers).toHaveLength(TOP_N);
    expect(report.top_customers[0]!.label).toBe(`Customer ${TOP_N + 4}`);
    expect(report.other_customers).toEqual({ count: 5, units: 5, revenue: 15 });
  });

  it("an empty period is still a report, with zero months", () => {
    const report = mergePages([], PERIOD);
    expect(report.totals).toEqual({ orders: 0, units: 0, revenue: 0 });
    expect(report.by_month.map((m) => m.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
  });
});

describe("monthsIn", () => {
  it("covers a period across a year end", () => {
    expect(monthsIn({ from: "2025-11-15", to: "2026-02-01" })).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });
});

describe("report params", () => {
  const ok = { v: 1, tenant: { orgId: "org1", userId: "user1", requestId: "req-1" }, reportId: crypto.randomUUID(), from: "2025-01-01", to: "2025-12-31" };

  it("accept a year, a leap year, and a single day", () => {
    expect(reportParamsSchema.safeParse(ok).success).toBe(true);
    expect(reportParamsSchema.safeParse({ ...ok, from: "2024-01-01", to: "2024-12-31" }).success).toBe(true);
    expect(reportParamsSchema.safeParse({ ...ok, from: "2025-03-01", to: "2026-02-28" }).success).toBe(true);
    expect(reportParamsSchema.safeParse({ ...ok, to: ok.from }).success).toBe(true);
    expect(oneYearAfter("2024-02-29")).toBe("2025-03-01");
  });

  it("step 14: accept up to two years (over one needs the user's confirmation), and know which need it", () => {
    expect(reportParamsSchema.safeParse({ ...ok, to: "2026-06-30" }).success).toBe(true);
    expect(reportParamsSchema.safeParse({ ...ok, to: "2026-12-31" }).success).toBe(true);
    expect(needsConfirmation({ from: ok.from, to: ok.to })).toBe(false);
    expect(needsConfirmation({ from: ok.from, to: "2026-01-01" })).toBe(true);
  });

  it("refuse a period over two years, backwards, a bad envelope or a bad id", () => {
    expect(reportParamsSchema.safeParse({ ...ok, to: "2027-01-01" }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...ok, from: "2025-12-31", to: "2025-01-01" }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...ok, tenant: { orgId: "org:other", userId: "u", requestId: "r" } }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...ok, reportId: "not-a-uuid" }).success).toBe(false);
    expect(reportParamsSchema.safeParse({ ...ok, v: 2 }).success).toBe(false);
  });
});
