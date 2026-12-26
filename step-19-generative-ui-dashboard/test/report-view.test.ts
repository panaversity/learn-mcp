import { describe, expect, it } from "vitest";
import {
  buildReportView,
  cleanReason,
  currentStepLabel,
  readSummary,
  shortSummary,
  type ReportRow
} from "../src/report-view";
import type { SalesReportSummary } from "../src/sales-report";

const summary = {
  v: 1,
  totals: { orderCount: 3, unitsSold: 5, revenue: 100 },
  months: [{ month: "2025-01" }, { month: "2025-02" }],
  topProducts: [1, 2, 3, 4].map((n) => ({ product: `P${n}`, unitsSold: n, revenue: n * 10 })),
  topCustomers: [1, 2, 3, 4].map((n) => ({ customer: `C${n}`, orders: n, unitsSold: n, revenue: n * 10 })),
  truncated: true
} as unknown as SalesReportSummary;

function row(overrides: Partial<ReportRow> = {}): ReportRow {
  return {
    run_id: "rep_unit",
    year: 2025,
    status: "awaiting_approval",
    summary: null,
    refusal_reason: null,
    approved_by: null,
    ...overrides
  };
}

describe("cleanReason", () => {
  it("collapses newlines and tabs and trims", () => {
    expect(cleanReason("  line one\r\nline\ttwo  ")).toBe("line one line two");
  });

  it("caps the reason at 300 characters", () => {
    expect(cleanReason("x".repeat(400))).toHaveLength(300);
  });
});

describe("readSummary", () => {
  it("returns null for anything that is not a version 1 summary", () => {
    expect(readSummary(null)).toBeNull();
    expect(readSummary("summary")).toBeNull();
    expect(readSummary({ v: 2, totals: {}, months: [] })).toBeNull();
    expect(readSummary({ v: 1, months: [] })).toBeNull();
    expect(readSummary({ v: 1, totals: {}, months: "none" })).toBeNull();
  });

  it("returns a valid summary unchanged", () => {
    expect(readSummary(summary)).toBe(summary);
  });
});

describe("shortSummary", () => {
  it("returns null without a summary", () => {
    expect(shortSummary(null)).toBeNull();
  });

  it("keeps the totals, three top products and customers, and the truncation flag", () => {
    const short = shortSummary(summary);
    expect(short?.totals).toEqual({ orderCount: 3, unitsSold: 5, revenue: 100 });
    expect(short?.monthCount).toBe(2);
    expect(short?.topProducts).toHaveLength(3);
    expect(short?.topCustomers).toHaveLength(3);
    expect(short?.truncated).toBe(true);
  });

  it("reports truncation only when it is exactly true", () => {
    const notTruncated = { ...summary, truncated: "yes" } as unknown as SalesReportSummary;
    expect(shortSummary(notTruncated)?.truncated).toBe(false);
  });
});

describe("currentStepLabel", () => {
  it("names each terminal report status", () => {
    expect(currentStepLabel("published", "complete")).toBe("finished: the report was published");
    expect(currentStepLabel("refused", "complete")).toBe("stopped: the report was refused");
    expect(currentStepLabel("expired", "complete")).toBe("stopped: the approval window expired");
    expect(currentStepLabel("cancelled", "terminated")).toBe("stopped: the task was cancelled");
  });

  it("distinguishes waiting from working for confirmation and approval", () => {
    expect(currentStepLabel("awaiting_confirmation", "waiting")).toBe("waiting for the user to confirm the report's size");
    expect(currentStepLabel("awaiting_confirmation", "running")).toBe("report sized; waiting to ask the user");
    expect(currentStepLabel("awaiting_approval", "waiting")).toBe("waiting for manager approval");
    expect(currentStepLabel("awaiting_approval", "running")).toBe("report ready; waiting for approval");
  });

  it("describes the instance status while running", () => {
    expect(currentStepLabel("running", "queued")).toBe("queued to start");
    expect(currentStepLabel("running", "running")).toBe("building the report (reading orders in pages)");
    expect(currentStepLabel("running", "running", { pagesRead: 2, ordersRead: 7 })).toContain("2 page(s), 7 order(s)");
    expect(currentStepLabel("running", "waiting")).toBe("pausing between durable steps");
    expect(currentStepLabel("running", "errored")).toBe("failed");
    expect(currentStepLabel("running", "terminated")).toBe("stopped");
    expect(currentStepLabel("running", "complete")).toBe("finished");
    expect(currentStepLabel("running", "something-new")).toBe("unknown");
  });
});

describe("buildReportView", () => {
  it("builds the structured view and the text lines", () => {
    const { structured, lines } = buildReportView(
      row({ period_start: "2025-01-01", period_end: "2025-12-31", pages_read: 2, orders_read: 9 }),
      "waiting",
      null
    );
    expect(structured.runId).toBe("rep_unit");
    expect(structured.period).toEqual({ from: "2025-01", to: "2025-12" });
    expect(structured.currentStep).toBe("waiting for manager approval");
    expect(structured.progress).toEqual({ pagesRead: 2, ordersRead: 9 });
    expect(lines.join("\n")).toContain("Period: 2025-01 to 2025-12.");
  });

  it("includes the error, the refusal reason and the short summary when present", () => {
    const refused = buildReportView(
      row({ status: "refused", refusal_reason: "not allowed", summary }),
      "complete",
      { name: "BoomError", message: "it broke" }
    );
    const text = refused.lines.join("\n");
    expect(text).toContain("Error: BoomError: it broke");
    expect(text).toContain("Reason: not allowed");
    expect(text).toContain("Totals: 3 order(s), 5 unit(s), revenue 100.");
    expect(refused.structured.summary?.topProducts).toHaveLength(3);
  });

  it("leaves the period null when the row has no period", () => {
    expect(buildReportView(row(), "running", null).structured.period).toBeNull();
  });
});
