// Step 13: pure, replay-safe logic behind the generate_sales_report Workflow.
// No I/O here, so these run in the plain Node pool with no Postgres.
import { describe, expect, it } from "vitest";
import { aggregate, formatCents, monthKey, summarize, toCents, toEpochMs, type SalesLine } from "../src/workflows/sales-report-logic.js";

function line(overrides: Partial<SalesLine> = {}): SalesLine {
  const orderedAtMs = Date.UTC(2025, 0, 15, 12, 0, 0);
  return {
    orderId: "order-1",
    orderedAtMs,
    month: monthKey(orderedAtMs),
    customerId: "customer-1",
    customerName: "Customer One",
    productId: "product-1",
    productName: "Product One",
    quantity: 2,
    unitPriceCents: 500,
    revenueCents: 1000,
    ...overrides,
  };
}

describe("Step 13 sales-report logic", () => {
  it("formats and parses money as integer cents (no floating-point drift)", () => {
    expect(toCents("12.34")).toBe(1234);
    expect(toCents(12.34)).toBe(1234);
    expect(toCents("0.1")).toBe(10);
    expect(() => toCents("not-a-number")).toThrow();
    expect(formatCents(123456)).toBe("$1,234.56");
    expect(formatCents(-5)).toBe("-$0.05");
  });

  it("keys months in UTC and parses timestamps deterministically", () => {
    expect(monthKey(Date.UTC(2025, 0, 1, 0, 0, 0))).toBe("2025-01");
    expect(monthKey(Date.UTC(2025, 11, 31, 23, 59, 59))).toBe("2025-12");
    expect(toEpochMs("2025-01-15T12:00:00.000Z")).toBe(Date.UTC(2025, 0, 15, 12));
    expect(() => toEpochMs("nope")).toThrow();
    expect(() => toEpochMs(undefined)).toThrow();
  });

  it("aggregates totals by month, product and customer with DISTINCT order counts", () => {
    const totals = aggregate([
      line(),
      line({ orderId: "order-2", quantity: 1, revenueCents: 500 }),
      line({ orderId: "order-2", productId: "product-2", productName: "Product Two", revenueCents: 250 }),
    ]);

    expect(totals.orderCount).toBe(2); // distinct orders, not lines
    expect(totals.lineCount).toBe(3);
    expect(totals.totalQuantity).toBe(5);
    expect(totals.totalRevenueCents).toBe(1750);
    expect(totals.byMonth["2025-01"]?.orderCount).toBe(2);
    expect(totals.byProduct["product-1"]?.quantity).toBe(3);
    expect(totals.byProduct["product-2"]?.name).toBe("Product Two");
    expect(totals.byCustomer["customer-1"]?.orderCount).toBe(2);
  });

  it("is pure: same input -> same output (a retried step cannot double-count)", () => {
    const lines = [line(), line({ orderId: "order-2" })];
    expect(aggregate(lines)).toEqual(aggregate(lines));
  });

  it("summarizes with bounded top lists and group counts", () => {
    const lines = Array.from({ length: 8 }, (_, i) =>
      line({ orderId: `order-${i}`, productId: `product-${i}`, productName: `Product ${i}`, revenueCents: (i + 1) * 100 }),
    );
    const summary = summarize(aggregate(lines), "2025-01-01", "2026-01-01");

    expect(summary.orderCount).toBe(8);
    expect(summary.productCount).toBe(8);
    expect(summary.topProducts).toHaveLength(5); // bounded for the model's context
    expect(summary.topProducts[0]?.productId).toBe("product-7"); // highest revenue first
    expect(summary.periodStart).toBe("2025-01-01");
    expect(summary.currency).toBe("USD");
  });

  it("handles an empty period without failing", () => {
    const summary = summarize(aggregate([]), "2025-01-01", "2026-01-01");
    expect(summary.orderCount).toBe(0);
    expect(summary.totalRevenueCents).toBe(0);
    expect(summary.topProducts).toEqual([]);
  });
});
