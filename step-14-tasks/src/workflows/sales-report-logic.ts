// Pure, replay-safe logic for the generate_sales_report Workflow.
// No I/O in this file: every read/write happens inside a named step.do callback in generate-sales-report.ts.
// Keeping aggregation pure makes each step safe to retry (idempotent) and easy to test.

/** One sales line read from Neon, already normalized. */
export interface SalesLine {
  orderId: string;
  orderedAtMs: number;      // epoch ms; JSON-safe (no Date objects cross a step boundary)
  month: string;            // "YYYY-MM" in UTC
  customerId: string;
  customerName: string;
  productId: string;
  productName: string;
  quantity: number;         // integer units
  unitPriceCents: number;   // integer cents; no floating-point money
  revenueCents: number;     // quantity * unitPriceCents
}

/** Accumulator for one group (a month, a product, or a customer). */
export interface Totals {
  quantity: number;         // units sold
  lineCount: number;        // order lines
  orderCount: number;       // distinct orders (tracked separately in merge)
  revenueCents: number;     // total revenue
}

export function emptyTotals(): Totals {
  return { quantity: 0, lineCount: 0, orderCount: 0, revenueCents: 0 };
}

/** Totals plus the display name for product/customer groups. */
export interface NamedTotals extends Totals { name: string; }

export interface AggregateTotals {
  orderCount: number;       // distinct orders in the period
  lineCount: number;
  totalQuantity: number;
  totalRevenueCents: number;
  totalRevenue: string;     // formatted dollars
  currency: string;
  byMonth: Record<string, Totals>;
  byProduct: Record<string, NamedTotals>;
  byCustomer: Record<string, NamedTotals>;
}

export interface ReportSummary {
  periodStart: string;      // ISO date
  periodEnd: string;        // ISO date (exclusive)
  orderCount: number;
  lineCount: number;
  totalQuantity: number;
  totalRevenueCents: number;
  totalRevenue: string;
  currency: string;
  monthCount: number;
  productCount: number;
  customerCount: number;
  topProducts: Array<{ productId: string; name: string; revenueCents: number; revenue: string; quantity: number }>;
  topCustomers: Array<{ customerId: string; name: string; revenueCents: number; revenue: string; quantity: number }>;
}

/** Integer cents from a Postgres numeric (string) or JS number. Fails closed on non-finite. */
export function toCents(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  if (!Number.isFinite(n)) throw new Error("non-finite money value in sales data");
  return Math.round(n * 100);
}

/** "YYYY-MM" in UTC for a timestamptz value. */
export function monthKey(orderedAtMs: number): string {
  const d = new Date(orderedAtMs);
  return `${d.getUTCFullYear().toString().padStart(4, "0")}-${(d.getUTCMonth() + 1).toString().padStart(2, "0")}`;
}

/** Parse a Postgres timestamptz (string | Date | number) to epoch ms. */
export function toEpochMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) throw new Error("invalid timestamp in sales data");
    return ms;
  }
  throw new Error("missing timestamp in sales data");
}

function addInto(target: Totals, quantity: number, revenueCents: number, orderIds: Set<string>, orderId: string): void {
  target.quantity += quantity;
  target.lineCount += 1;
  target.revenueCents += revenueCents;
  orderIds.add(orderId);
  target.orderCount = orderIds.size;
}

/**
 * Merge sales lines into totals by month / product / customer.
 * Pure: same input -> same output. orderCount per group counts DISTINCT orders via orderId sets.
 */
export function aggregate(lines: readonly SalesLine[]): AggregateTotals {
  const byMonth: Record<string, Totals> = {};
  const byProduct: Record<string, NamedTotals> = {};
  const byCustomer: Record<string, NamedTotals> = {};
  const monthOrders: Record<string, Set<string>> = {};
  const productOrders: Record<string, Set<string>> = {};
  const customerOrders: Record<string, Set<string>> = {};
  const allOrders = new Set<string>();
  let totalQuantity = 0;
  let totalRevenueCents = 0;

  for (const line of lines) {
    allOrders.add(line.orderId);
    totalQuantity += line.quantity;
    totalRevenueCents += line.revenueCents;

    const m = (byMonth[line.month] ??= emptyTotals());
    (monthOrders[line.month] ??= new Set<string>());
    addInto(m, line.quantity, line.revenueCents, monthOrders[line.month]!, line.orderId);

    const pKey = line.productId;
    const p = (byProduct[pKey] ??= { ...emptyTotals(), name: line.productName });
    (productOrders[pKey] ??= new Set<string>());
    addInto(p, line.quantity, line.revenueCents, productOrders[pKey]!, line.orderId);

    const cKey = line.customerId;
    const c = (byCustomer[cKey] ??= { ...emptyTotals(), name: line.customerName });
    (customerOrders[cKey] ??= new Set<string>());
    addInto(c, line.quantity, line.revenueCents, customerOrders[cKey]!, line.orderId);
  }

  return {
    orderCount: allOrders.size,
    lineCount: lines.length,
    totalQuantity,
    totalRevenueCents,
    totalRevenue: formatCents(totalRevenueCents),
    currency: "USD",
    byMonth,
    byProduct,
    byCustomer,
  };
}

/** Build the short, bounded summary saved alongside the full totals. */
export function summarize(totals: AggregateTotals, periodStart: string, periodEnd: string): ReportSummary {
  const topProducts = Object.entries(totals.byProduct)
    .sort((a, b) => b[1].revenueCents - a[1].revenueCents || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([productId, t]) => ({ productId, name: t.name, revenueCents: t.revenueCents, revenue: formatCents(t.revenueCents), quantity: t.quantity }));
  const topCustomers = Object.entries(totals.byCustomer)
    .sort((a, b) => b[1].revenueCents - a[1].revenueCents || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([customerId, t]) => ({ customerId, name: t.name, revenueCents: t.revenueCents, revenue: formatCents(t.revenueCents), quantity: t.quantity }));
  return {
    periodStart, periodEnd,
    orderCount: totals.orderCount,
    lineCount: totals.lineCount,
    totalQuantity: totals.totalQuantity,
    totalRevenueCents: totals.totalRevenueCents,
    totalRevenue: formatCents(totals.totalRevenueCents),
    currency: totals.currency,
    monthCount: Object.keys(totals.byMonth).length,
    productCount: Object.keys(totals.byProduct).length,
    customerCount: Object.keys(totals.byCustomer).length,
    topProducts, topCustomers,
  };
}

/** Integer cents -> "$1,234.56". Negative-safe. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(cents));
  const dollars = Math.floor(abs / 100);
  const rest = (abs % 100).toString().padStart(2, "0");
  return `${sign}$${dollars.toLocaleString("en-US")}.${rest}`;
}
