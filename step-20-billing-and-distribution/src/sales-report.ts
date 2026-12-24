import { z } from "zod";
import { PLAN_IDS } from "./billing";
import { tenantEnvelopeSchema } from "./tenant";

/** Event type the approve_report tool sends and the Workflow waits for. */
export const SALES_REPORT_EVENT_TYPE = "report-approved";

/** Event type tasks/update sends when the user answers the size confirmation. */
export const SALES_REPORT_CONFIRM_EVENT_TYPE = "report-size-confirmed";

/** How long a report waits for a manager before it expires. */
export const SALES_REPORT_WAIT_TIMEOUT = "7 days";

/** How long a report waits for the user to confirm a large report. */
export const SALES_REPORT_CONFIRM_TIMEOUT = "1 day";

/** A report covering more months than this asks the user first. */
export const CONFIRM_AFTER_MONTHS = 12;

/** Upper bound on a report's span, so one request cannot read forever. */
export const MAX_REPORT_MONTHS = 24;

/** One month, written YYYY-MM. */
export const REPORT_MONTH_SCHEMA = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM, for example 2025-01.");

/** Whole months from `from` to `to`, inclusive (2025-01 to 2025-12 is 12). */
export function monthsInPeriod(from: string, to: string): number {
  const index = (month: string) => {
    const [year, monthNumber] = month.split("-").map(Number);
    return year * 12 + (monthNumber - 1);
  };
  return index(to) - index(from) + 1;
}

/** First day of the period, for the page query's lower bound. */
export function periodStartDate(from: string): string {
  return `${from}-01`;
}

/** First day after the period, for the page query's exclusive upper bound. */
export function periodEndExclusive(to: string): string {
  const [year, monthNumber] = to.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
}

/** Last day of the period, for display. */
export function periodEndDate(to: string): string {
  const [year, monthNumber] = to.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
}

/** Orders read per page. Each page's aggregate is saved as one step result. */
export const SALES_REPORT_PAGE_SIZE = 500;

/** Upper bound on pages read, so one huge year cannot run forever. */
export const MAX_REPORT_PAGES = 40;

/** Rows the finished report shows for products and customers. */
export const REPORT_TOP_N = 10;

export const REPORT_STATUSES = ["running", "awaiting_confirmation", "awaiting_approval", "published", "refused", "expired", "cancelled"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/**
 * The Workflow's params: the tenant envelope from the verified token plus the
 * report period (inclusive months, YYYY-MM). Validated at the top of run(),
 * because Workflow types are not checked at run time.
 */
export const salesReportParamsSchema = z.object({
  v: z.literal(1),
  tenant: tenantEnvelopeSchema,
  from: REPORT_MONTH_SCHEMA,
  to: REPORT_MONTH_SCHEMA,
  minimumPlan: z.enum(PLAN_IDS).optional()
}).strict().refine((value) => monthsInPeriod(value.from, value.to) >= 1, {
  message: "The report period must end in the same month or a later one.",
  path: ["to"]
}).refine((value) => monthsInPeriod(value.from, value.to) <= MAX_REPORT_MONTHS, {
  message: `The report period must cover at most ${MAX_REPORT_MONTHS} months.`,
  path: ["to"]
});

export type SalesReportParams = z.infer<typeof salesReportParamsSchema>;

/** The tool input for a report over a period, for clients that can pick one. */
export const reportPeriodInputSchema = z.object({
  from: REPORT_MONTH_SCHEMA.describe("First month of the report, YYYY-MM."),
  to: REPORT_MONTH_SCHEMA.describe("Last month of the report, inclusive, YYYY-MM."),
  confirmationToken: z.string().max(4096).optional()
}).strict().refine((value) => monthsInPeriod(value.from, value.to) >= 1, {
  message: "The report period must end in the same month or a later one.",
  path: ["to"]
}).refine((value) => monthsInPeriod(value.from, value.to) <= MAX_REPORT_MONTHS, {
  message: `The report period must cover at most ${MAX_REPORT_MONTHS} months.`,
  path: ["to"]
});

/** The answer to the size confirmation, sent by tasks/update and validated by the Workflow. */
export const reportConfirmationEventSchema = z.object({
  responderId: z.string().trim().min(1).max(128),
  confirmed: z.boolean(),
  reason: z.string().trim().max(300).optional()
}).strict();

export type ReportConfirmationEvent = z.infer<typeof reportConfirmationEventSchema>;

/** The approval event's payload. Sent by approve_report, validated by the Workflow. */
export const reportApprovalEventSchema = z.object({
  approverId: z.string().trim().min(1).max(128),
  approved: z.boolean(),
  reason: z.string().trim().max(300).optional()
}).strict();

export type ReportApprovalEvent = z.infer<typeof reportApprovalEventSchema>;

/** One order line as the page query returns it (pg makes numeric a string). */
export type OrderPageRow = {
  orderId: string;
  orderedAt: string;
  customerId: string;
  customerName: string;
  productId: string | null;
  productName: string | null;
  quantity: number | null;
  unitPrice: string | null;
};

/**
 * One page's contribution to the report. Money stays in integer cents here so
 * repeated additions never drift; it becomes dollars only in the summary.
 */
export type ReportPageAggregate = {
  page: number;
  done: boolean;
  nextCursor: { orderedAt: string; orderId: string } | null;
  months: Array<{ month: string; orders: number; unitsSold: number; revenueCents: number }>;
  products: Array<{ productId: string; product: string; unitsSold: number; revenueCents: number }>;
  customers: Array<{ customerId: string; customer: string; orders: number; unitsSold: number; revenueCents: number }>;
  totals: { orderCount: number; unitsSold: number; revenueCents: number };
};

export type SalesReportSummary = {
  v: 1;
  year: number;
  from: string;
  to: string;
  pageCount: number;
  truncated: boolean;
  totals: { orderCount: number; unitsSold: number; revenue: number };
  months: Array<{ month: string; orders: number; unitsSold: number; revenue: number }>;
  topProducts: Array<{ productId: string; product: string; unitsSold: number; revenue: number }>;
  topCustomers: Array<{ customerId: string; customer: string; orders: number; unitsSold: number; revenue: number }>;
};

/**
 * One page of a year's orders with their line items, keyset-paged on
 * (ordered_at, order_id). The page is chosen first and joined second, so a
 * page never cuts an order in half.
 */
export const SALES_REPORT_PAGE_SQL = `
  WITH page_orders AS (
    SELECT o.order_id, o.ordered_at, o.customer_id
    FROM public.orders o
    WHERE o.org_id = $1
      AND o.ordered_at >= $2::date
      AND o.ordered_at < $3::date
      AND ($4::date IS NULL OR (o.ordered_at, o.order_id) > ($4::date, $5::text))
    ORDER BY o.ordered_at, o.order_id
    LIMIT $6
  )
  SELECT p.order_id AS "orderId",
         to_char(p.ordered_at, 'YYYY-MM-DD') AS "orderedAt",
         p.customer_id AS "customerId",
         c.full_name AS "customerName",
         i.product_id AS "productId",
         pr.name AS "productName",
         i.quantity AS "quantity",
         i.unit_price::text AS "unitPrice"
  FROM page_orders p
  JOIN public.customers c ON c.org_id = $1 AND c.customer_id = p.customer_id
  LEFT JOIN public.order_items i ON i.org_id = $1 AND i.order_id = p.order_id
  LEFT JOIN public.products pr ON pr.org_id = $1 AND pr.product_id = i.product_id
  ORDER BY p.ordered_at, p.order_id, i.line_number
`;

function centsToAmount(cents: number): number {
  return Math.round(cents) / 100;
}

/**
 * Turn one page of joined order rows into its aggregate. Pure: the same rows
 * always give the same result, so a retried step recomputes the same page.
 * Reads `pageSize + 1` orders; the extra one only proves there is a next page
 * and is left for it.
 */
export function aggregateOrderRows(
  rows: OrderPageRow[],
  page: number,
  pageSize: number = SALES_REPORT_PAGE_SIZE
): ReportPageAggregate {
  const orders = new Map<string, {
    orderedAt: string;
    customerId: string;
    customerName: string;
    unitsSold: number;
    revenueCents: number;
  }>();

  for (const row of rows) {
    const order = orders.get(row.orderId) ?? {
      orderedAt: row.orderedAt,
      customerId: row.customerId,
      customerName: row.customerName,
      unitsSold: 0,
      revenueCents: 0
    };
    if (row.quantity !== null && row.unitPrice !== null) {
      order.unitsSold += row.quantity;
      order.revenueCents += Math.round(Number(row.unitPrice) * 100) * row.quantity;
    }
    orders.set(row.orderId, order);
  }

  const entries = [...orders.entries()]
    .sort(([leftId, left], [rightId, right]) =>
      left.orderedAt === right.orderedAt
        ? leftId.localeCompare(rightId)
        : left.orderedAt.localeCompare(right.orderedAt)
    );
  const hasMore = entries.length > pageSize;
  if (hasMore) entries.pop();
  const last = entries[entries.length - 1];

  const months = new Map<string, { orders: number; unitsSold: number; revenueCents: number }>();
  const customers = new Map<string, { customer: string; orders: number; unitsSold: number; revenueCents: number }>();
  const totals = { orderCount: 0, unitsSold: 0, revenueCents: 0 };

  for (const [, order] of entries) {
    const month = order.orderedAt.slice(0, 7);
    const monthEntry = months.get(month) ?? { orders: 0, unitsSold: 0, revenueCents: 0 };
    monthEntry.orders += 1;
    monthEntry.unitsSold += order.unitsSold;
    monthEntry.revenueCents += order.revenueCents;
    months.set(month, monthEntry);

    const customerEntry = customers.get(order.customerId) ?? {
      customer: order.customerName,
      orders: 0,
      unitsSold: 0,
      revenueCents: 0
    };
    customerEntry.orders += 1;
    customerEntry.unitsSold += order.unitsSold;
    customerEntry.revenueCents += order.revenueCents;
    customers.set(order.customerId, customerEntry);

    totals.orderCount += 1;
    totals.unitsSold += order.unitsSold;
    totals.revenueCents += order.revenueCents;
  }

  const keptOrderIds = new Set(entries.map(([orderId]) => orderId));
  const products = new Map<string, { product: string; unitsSold: number; revenueCents: number }>();
  for (const row of rows) {
    if (!keptOrderIds.has(row.orderId) || row.productId === null || row.productName === null) continue;
    if (row.quantity === null || row.unitPrice === null) continue;
    const productEntry = products.get(row.productId) ?? { product: row.productName, unitsSold: 0, revenueCents: 0 };
    productEntry.unitsSold += row.quantity;
    productEntry.revenueCents += Math.round(Number(row.unitPrice) * 100) * row.quantity;
    products.set(row.productId, productEntry);
  }

  return {
    page,
    done: !hasMore,
    nextCursor: hasMore && last ? { orderedAt: last[1].orderedAt, orderId: last[0] } : null,
    months: [...months.entries()]
      .map(([month, entry]) => ({ month, ...entry }))
      .sort((left, right) => left.month.localeCompare(right.month)),
    products: [...products.entries()].map(([productId, entry]) => ({ productId, ...entry })),
    customers: [...customers.entries()].map(([customerId, entry]) => ({ customerId, ...entry })),
    totals
  };
}

/**
 * Merge the saved pages into the finished report. Pure: it only reads step
 * results, so a retried combine step rebuilds exactly the same summary.
 */
export function mergeReportPages(
  pages: ReportPageAggregate[],
  options: { from: string; to: string; maxPages?: number }
): SalesReportSummary {
  const maxPages = options.maxPages ?? MAX_REPORT_PAGES;
  const months = new Map<string, { orders: number; unitsSold: number; revenueCents: number }>();
  const products = new Map<string, { product: string; unitsSold: number; revenueCents: number }>();
  const customers = new Map<string, { customer: string; orders: number; unitsSold: number; revenueCents: number }>();
  const totals = { orderCount: 0, unitsSold: 0, revenueCents: 0 };

  for (const page of pages) {
    for (const month of page.months) {
      const entry = months.get(month.month) ?? { orders: 0, unitsSold: 0, revenueCents: 0 };
      entry.orders += month.orders;
      entry.unitsSold += month.unitsSold;
      entry.revenueCents += month.revenueCents;
      months.set(month.month, entry);
    }
    for (const product of page.products) {
      const entry = products.get(product.productId) ?? { product: product.product, unitsSold: 0, revenueCents: 0 };
      entry.unitsSold += product.unitsSold;
      entry.revenueCents += product.revenueCents;
      products.set(product.productId, entry);
    }
    for (const customer of page.customers) {
      const entry = customers.get(customer.customerId) ?? { customer: customer.customer, orders: 0, unitsSold: 0, revenueCents: 0 };
      entry.orders += customer.orders;
      entry.unitsSold += customer.unitsSold;
      entry.revenueCents += customer.revenueCents;
      customers.set(customer.customerId, entry);
    }
    totals.orderCount += page.totals.orderCount;
    totals.unitsSold += page.totals.unitsSold;
    totals.revenueCents += page.totals.revenueCents;
  }

  return {
    v: 1,
    year: Number(options.from.slice(0, 4)),
    from: options.from,
    to: options.to,
    pageCount: pages.length,
    truncated: pages.length >= maxPages && pages[pages.length - 1]?.done === false,
    totals: {
      orderCount: totals.orderCount,
      unitsSold: totals.unitsSold,
      revenue: centsToAmount(totals.revenueCents)
    },
    months: [...months.entries()]
      .map(([month, entry]) => ({
        month,
        orders: entry.orders,
        unitsSold: entry.unitsSold,
        revenue: centsToAmount(entry.revenueCents)
      }))
      .sort((left, right) => left.month.localeCompare(right.month)),
    topProducts: [...products.entries()]
      .map(([productId, entry]) => ({
        productId,
        product: entry.product,
        unitsSold: entry.unitsSold,
        revenue: centsToAmount(entry.revenueCents)
      }))
      .sort((left, right) => right.revenue - left.revenue || left.product.localeCompare(right.product))
      .slice(0, REPORT_TOP_N),
    topCustomers: [...customers.entries()]
      .map(([customerId, entry]) => ({
        customerId,
        customer: entry.customer,
        orders: entry.orders,
        unitsSold: entry.unitsSold,
        revenue: centsToAmount(entry.revenueCents)
      }))
      .sort((left, right) => right.revenue - left.revenue || left.customer.localeCompare(right.customer))
      .slice(0, REPORT_TOP_N)
  };
}
