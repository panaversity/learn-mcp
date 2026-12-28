/**
 * Step 13: turning pages of order totals into one sales report.
 *
 * Each "read-orders-page-N" step asks Postgres to add up ONE page of orders
 * (up to 500) by month, product and customer, and returns those partial
 * totals. Postgres does the adding up, so each step uses very little CPU in
 * the Worker (a Workflow step gets 10 ms of CPU on the Workers Free plan).
 *
 * mergePages then adds the pages together. It is a pure function (no database,
 * no clock, no randomness): the same pages always give the same report, which
 * is what makes the "compute-totals" step safe to run again.
 *
 * Money is counted in whole cents, so adding many pages never drifts the way
 * adding decimal amounts like 0.1 + 0.2 does.
 *
 * Why summing per-page order counts is exact: a page is a set of whole ORDERS
 * (never half an order), so an order is counted in exactly one page.
 */

/** One group's totals within one page: a month, a product or a customer. */
export type Bucket = {
  /** What identifies the group: "2026-03", a product_id or a customer_id. */
  key: string;
  /** What a person reads: the month again, the product's or the customer's name. */
  label: string;
  /** A little context: the product's category, the customer's city. */
  detail: string | null;
  orders: number;
  units: number;
  revenue_cents: number;
};

/** What one page step returns (and Cloudflare saves): a few kilobytes. */
export type PageTotals = {
  orders: number;
  units: number;
  revenue_cents: number;
  months: Bucket[];
  products: Bucket[];
  customers: Bucket[];
};

export type ReportLine = { label: string; detail: string | null; orders: number; units: number; revenue: number };
export type Others = { count: number; units: number; revenue: number };

/** The finished report, saved in reports.result. */
export type SalesReport = {
  period: { from: string; to: string };
  totals: { orders: number; units: number; revenue: number };
  /** Every month in the period, oldest first, including months with no sales. */
  by_month: Array<{ month: string; orders: number; units: number; revenue: number }>;
  top_products: ReportLine[];
  /** Everything outside the top products, added up. */
  other_products: Others;
  top_customers: ReportLine[];
  other_customers: Others;
};

export const TOP_N = 20;

export function mergePages(pages: readonly PageTotals[], period: { from: string; to: string }): SalesReport {
  const months = sumBuckets(pages.flatMap((p) => p.months));
  const products = rank(sumBuckets(pages.flatMap((p) => p.products)));
  const customers = rank(sumBuckets(pages.flatMap((p) => p.customers)));

  return {
    period: { ...period },
    totals: {
      orders: sum(pages, (p) => p.orders),
      units: sum(pages, (p) => p.units),
      revenue: toMoney(sum(pages, (p) => p.revenue_cents)),
    },
    by_month: monthsIn(period).map((month) => {
      const b = months.find((m) => m.key === month);
      return { month, orders: b?.orders ?? 0, units: b?.units ?? 0, revenue: toMoney(b?.revenue_cents ?? 0) };
    }),
    top_products: products.slice(0, TOP_N).map(toLine),
    other_products: others(products.slice(TOP_N)),
    top_customers: customers.slice(0, TOP_N).map(toLine),
    other_customers: others(customers.slice(TOP_N)),
  };
}

/** Adds up buckets with the same key. The label and detail come from the first one seen. */
function sumBuckets(buckets: readonly Bucket[]): Bucket[] {
  const byKey = new Map<string, Bucket>();
  for (const b of buckets) {
    const seen = byKey.get(b.key);
    if (!seen) byKey.set(b.key, { ...b });
    else {
      seen.orders += b.orders;
      seen.units += b.units;
      seen.revenue_cents += b.revenue_cents;
    }
  }
  return [...byKey.values()];
}

/** Highest revenue first; ties by name, then key, so the order never depends on how the pages fell. */
function rank(buckets: Bucket[]): Bucket[] {
  return buckets.sort((a, b) => b.revenue_cents - a.revenue_cents || a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
}

const toLine = (b: Bucket): ReportLine => ({ label: b.label, detail: b.detail, orders: b.orders, units: b.units, revenue: toMoney(b.revenue_cents) });

function others(rest: readonly Bucket[]): Others {
  return { count: rest.length, units: sum(rest, (b) => b.units), revenue: toMoney(sum(rest, (b) => b.revenue_cents)) };
}

function sum<T>(items: readonly T[], of: (item: T) => number): number {
  return items.reduce((total, item) => total + of(item), 0);
}

const toMoney = (cents: number): number => cents / 100;

/** "YYYY-MM" for every month the period touches, oldest first. */
export function monthsIn(period: { from: string; to: string }): string[] {
  const months: string[] = [];
  let [y, m] = period.from.split("-").map(Number) as [number, number];
  const [endY, endM] = period.to.split("-").map(Number) as [number, number];
  while (y < endY || (y === endY && m <= endM)) {
    months.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) [y, m] = [y + 1, 1];
  }
  return months;
}
