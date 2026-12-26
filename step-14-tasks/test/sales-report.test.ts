import { describe, expect, it } from "vitest";
import {
  MAX_REPORT_PAGES,
  REPORT_TOP_N,
  aggregateOrderRows,
  mergeReportPages,
  reportApprovalEventSchema,
  salesReportParamsSchema,
  type OrderPageRow,
  type ReportPageAggregate
} from "../src/sales-report";

function row(overrides: Partial<OrderPageRow> & Pick<OrderPageRow, "orderId" | "orderedAt">): OrderPageRow {
  return {
    customerId: "cust-1",
    customerName: "Acme",
    productId: "prod-1",
    productName: "Widget",
    quantity: 1,
    unitPrice: "10.00",
    ...overrides
  };
}

describe("sales report params and events", () => {
  it("accepts an envelope plus a period and rejects anything else", () => {
    const tenant = { orgId: "org-1", userId: "user-1", requestId: "req-1" };
    expect(salesReportParamsSchema.safeParse({ v: 1, tenant, from: "2025-01", to: "2025-12" }).success).toBe(true);
    expect(salesReportParamsSchema.safeParse({ v: 1, tenant, from: "2024-07", to: "2025-12" }).success).toBe(true);
    expect(salesReportParamsSchema.safeParse({ v: 1, tenant, from: "2025-13", to: "2025-12" }).success).toBe(false);
    expect(salesReportParamsSchema.safeParse({ v: 1, tenant, from: "2025-06", to: "2025-01" }).success).toBe(false);
    expect(salesReportParamsSchema.safeParse({ v: 1, tenant, from: "2024-01", to: "2026-01" }).success).toBe(false);
    expect(salesReportParamsSchema.safeParse({ v: 1, from: "2025-01", to: "2025-12" }).success).toBe(false);
    expect(salesReportParamsSchema.safeParse({ v: 1, tenant, from: "2025-01", to: "2025-12", orgId: "org-2" }).success).toBe(false);
  });

  it("validates the approval event payload", () => {
    expect(reportApprovalEventSchema.safeParse({ approverId: "admin-1", approved: true }).success).toBe(true);
    expect(reportApprovalEventSchema.safeParse({ approverId: "admin-1", approved: false, reason: "wrong year" }).success).toBe(true);
    expect(reportApprovalEventSchema.safeParse({ approved: true }).success).toBe(false);
    expect(reportApprovalEventSchema.safeParse({ approverId: "admin-1", approved: true, extra: 1 }).success).toBe(false);
    expect(reportApprovalEventSchema.safeParse({ approverId: "admin-1", approved: true, reason: "x".repeat(301) }).success).toBe(false);
  });
});

describe("aggregateOrderRows", () => {
  const rows: OrderPageRow[] = [
    row({ orderId: "order-1", orderedAt: "2025-01-10", productId: "prod-1", productName: "Widget", quantity: 2, unitPrice: "10.00" }),
    row({ orderId: "order-1", orderedAt: "2025-01-10", productId: "prod-2", productName: "Gadget", quantity: 1, unitPrice: "5.50" }),
    row({ orderId: "order-2", orderedAt: "2025-02-03", customerId: "cust-2", customerName: "Beta", productId: "prod-1", productName: "Widget", quantity: 3, unitPrice: "10.00" })
  ];

  it("aggregates months, products, customers and totals per order", () => {
    const page = aggregateOrderRows(rows, 1);
    expect(page.done).toBe(true);
    expect(page.nextCursor).toBeNull();
    expect(page.totals).toEqual({ orderCount: 2, unitsSold: 6, revenueCents: 5550 });
    expect(page.months).toEqual([
      { month: "2025-01", orders: 1, unitsSold: 3, revenueCents: 2550 },
      { month: "2025-02", orders: 1, unitsSold: 3, revenueCents: 3000 }
    ]);
    expect(page.products).toEqual([
      { productId: "prod-1", product: "Widget", unitsSold: 5, revenueCents: 5000 },
      { productId: "prod-2", product: "Gadget", unitsSold: 1, revenueCents: 550 }
    ]);
    expect(page.customers).toEqual([
      { customerId: "cust-1", customer: "Acme", orders: 1, unitsSold: 3, revenueCents: 2550 },
      { customerId: "cust-2", customer: "Beta", orders: 1, unitsSold: 3, revenueCents: 3000 }
    ]);
  });

  it("leaves the extra order for the next page when the page is full", () => {
    const page = aggregateOrderRows(rows, 1, 1);
    expect(page.done).toBe(false);
    expect(page.nextCursor).toEqual({ orderedAt: "2025-01-10", orderId: "order-1" });
    expect(page.totals).toEqual({ orderCount: 1, unitsSold: 3, revenueCents: 2550 });
    expect(page.products.map((product) => product.productId)).toEqual(["prod-1", "prod-2"]);
  });

  it("returns an empty, finished page for no rows", () => {
    const page = aggregateOrderRows([], 1);
    expect(page.done).toBe(true);
    expect(page.nextCursor).toBeNull();
    expect(page.totals).toEqual({ orderCount: 0, unitsSold: 0, revenueCents: 0 });
    expect(page.months).toEqual([]);
  });
});

describe("mergeReportPages", () => {
  function page(overrides: Partial<ReportPageAggregate> = {}): ReportPageAggregate {
    return {
      page: 1,
      done: true,
      nextCursor: null,
      months: [],
      products: [],
      customers: [],
      totals: { orderCount: 0, unitsSold: 0, revenueCents: 0 },
      ...overrides
    };
  }

  it("adds up months and totals across pages", () => {
    const summary = mergeReportPages([
      page({
        months: [{ month: "2025-01", orders: 2, unitsSold: 3, revenueCents: 1000 }],
        totals: { orderCount: 2, unitsSold: 3, revenueCents: 1000 }
      }),
      page({
        page: 2,
        months: [
          { month: "2025-01", orders: 1, unitsSold: 2, revenueCents: 500 },
          { month: "2025-02", orders: 4, unitsSold: 6, revenueCents: 2500 }
        ],
        totals: { orderCount: 5, unitsSold: 8, revenueCents: 3000 }
      })
    ], { from: "2025-01", to: "2025-12" });

    expect(summary.pageCount).toBe(2);
    expect(summary.truncated).toBe(false);
    expect(summary.totals).toEqual({ orderCount: 7, unitsSold: 11, revenue: 40 });
    expect(summary.months).toEqual([
      { month: "2025-01", orders: 3, unitsSold: 5, revenue: 15 },
      { month: "2025-02", orders: 4, unitsSold: 6, revenue: 25 }
    ]);
  });

  it("keeps only the top products and customers by revenue", () => {
    const products = Array.from({ length: REPORT_TOP_N + 2 }, (_, index) => ({
      productId: `prod-${index}`,
      product: `Product ${index}`,
      unitsSold: 1,
      revenueCents: 100 * index
    }));
    const customers = products.map((product, index) => ({
      customerId: `cust-${index}`,
      customer: `Customer ${index}`,
      orders: 1,
      unitsSold: 1,
      revenueCents: 100 * index
    }));
    const summary = mergeReportPages([page({ products, customers })], { from: "2025-01", to: "2025-12" });

    expect(summary.topProducts).toHaveLength(REPORT_TOP_N);
    expect(summary.topProducts[0]?.productId).toBe(`prod-${REPORT_TOP_N + 1}`);
    expect(summary.topProducts.at(-1)?.productId).toBe("prod-2");
    expect(summary.topCustomers).toHaveLength(REPORT_TOP_N);
    expect(summary.topCustomers[0]?.customerId).toBe(`cust-${REPORT_TOP_N + 1}`);
  });

  it("marks a report truncated when the page cap stopped it early", () => {
    const pages = Array.from({ length: MAX_REPORT_PAGES }, (_, index) =>
      page({ page: index + 1, done: false, nextCursor: { orderedAt: "2025-12-31", orderId: "last" } })
    );
    expect(mergeReportPages(pages, { from: "2025-01", to: "2025-12" }).truncated).toBe(true);
    expect(mergeReportPages(pages.slice(0, 2), { from: "2025-01", to: "2025-12" }).truncated).toBe(false);
  });
});
