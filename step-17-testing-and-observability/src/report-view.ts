import type { ReportStatus, SalesReportSummary } from "./sales-report";

/** The report row, read back for get_report_status and tasks/get. */
export type ReportRow = {
  run_id: string;
  year: number;
  status: ReportStatus;
  summary: unknown;
  refusal_reason: string | null;
  approved_by: string | null;
  period_start?: string | null;
  period_end?: string | null;
  pages_read?: number;
  orders_read?: number;
};

/** One-line, length-limited text for the user: never raw SQL or secrets. */
export function cleanReason(text: string): string {
  return text.replace(/[\r\n\t]+/g, " ").trim().slice(0, 300);
}

export function readSummary(raw: unknown): SalesReportSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<SalesReportSummary>;
  if (candidate.v !== 1 || !candidate.totals || !Array.isArray(candidate.months)) return null;
  return raw as SalesReportSummary;
}

/** A few of the report's numbers, not the whole payload. */
export function shortSummary(summary: SalesReportSummary | null) {
  if (!summary) return null;
  return {
    totals: summary.totals,
    monthCount: summary.months.length,
    topProducts: (Array.isArray(summary.topProducts) ? summary.topProducts : []).slice(0, 3).map((product) => ({
      product: product.product,
      unitsSold: product.unitsSold,
      revenue: product.revenue
    })),
    topCustomers: (Array.isArray(summary.topCustomers) ? summary.topCustomers : []).slice(0, 3).map((customer) => ({
      customer: customer.customer,
      orders: customer.orders,
      unitsSold: customer.unitsSold,
      revenue: customer.revenue
    })),
    truncated: summary.truncated === true
  };
}

/**
 * The stage a run is at, from the report row plus the instance's own status.
 * The row outlives the instance, so it is the source of truth.
 */
export function currentStepLabel(
  status: ReportStatus,
  instanceStatus: string,
  progress?: { pagesRead?: number; ordersRead?: number }
): string {
  if (status === "published") return "finished: the report was published";
  if (status === "refused") return "stopped: the report was refused";
  if (status === "expired") return "stopped: the approval window expired";
  if (status === "cancelled") return "stopped: the task was cancelled";
  if (status === "awaiting_confirmation") {
    return instanceStatus === "waiting" ? "waiting for the user to confirm the report's size" : "report sized; waiting to ask the user";
  }
  if (status === "awaiting_approval") {
    return instanceStatus === "waiting" ? "waiting for manager approval" : "report ready; waiting for approval";
  }
  switch (instanceStatus) {
    case "queued":
      return "queued to start";
    case "running":
      return progress?.pagesRead
        ? `building the report: ${progress.pagesRead} page(s), ${progress.ordersRead ?? 0} order(s) read so far`
        : "building the report (reading orders in pages)";
    case "waiting":
      return "pausing between durable steps";
    case "errored":
      return "failed";
    case "terminated":
      return "stopped";
    case "complete":
      return "finished";
    default:
      return "unknown";
  }
}

/**
 * The one report view both get_report_status and tasks/get return, so the
 * fallback tools and the task never disagree about a report's state.
 */
export function buildReportView(
  report: ReportRow,
  instanceStatus: string,
  error: { name: string; message: string } | null
) {
  const summary = readSummary(report.summary);
  const period = report.period_start && report.period_end
    ? { from: report.period_start.slice(0, 7), to: report.period_end.slice(0, 7) }
    : null;
  const structured = {
    scope: "verified signed-in company" as const,
    runId: report.run_id,
    year: report.year,
    period,
    reportStatus: report.status,
    instanceStatus,
    currentStep: currentStepLabel(report.status, instanceStatus, {
      pagesRead: report.pages_read,
      ordersRead: report.orders_read
    }),
    progress: { pagesRead: report.pages_read ?? 0, ordersRead: report.orders_read ?? 0 },
    error,
    refusalReason: report.refusal_reason,
    approvedBy: report.approved_by,
    summary: shortSummary(summary)
  };

  const lines = [`Report ${structured.runId} (${structured.year}): ${structured.reportStatus}.`, `Current step: ${structured.currentStep}.`];
  if (period) lines.push(`Period: ${period.from} to ${period.to}.`);
  if (error) lines.push(`Error: ${error.name}: ${error.message}`);
  if (structured.refusalReason) lines.push(`Reason: ${structured.refusalReason}`);
  if (structured.summary) {
    lines.push(`Totals: ${structured.summary.totals.orderCount} order(s), ${structured.summary.totals.unitsSold} unit(s), revenue ${structured.summary.totals.revenue}.`);
    if (structured.summary.topProducts.length > 0) {
      lines.push(`Top products: ${structured.summary.topProducts.map((product) => `${product.product} (${product.unitsSold} unit(s), ${product.revenue})`).join("; ")}.`);
    }
  }

  return { structured, lines };
}
