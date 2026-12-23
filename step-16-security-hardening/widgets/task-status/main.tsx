import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "./task-status.css";
import { formatCount, formatMoney } from "../shared/format";
import { firstText, useStockroomApp } from "../shared/use-stockroom-app";

/**
 * Step 14: TaskStatus, a widget for a sales report being built in the
 * background (generate_sales_report, or start_sales_report as the fallback).
 *
 * It shows progress while the report is built, then the finished report. It
 * works the same in every MCP Apps host, with or without the Tasks extension:
 * it takes the report id from the tool's result, then asks the server how the
 * report is going with get_report_status (callServerTool, through the host,
 * with the user's own token, so it sees only what the user may see). It asks
 * every few seconds while the report is being built and stops once it isn't.
 */

// The shapes it can be opened with (structuredContent of the linked tools).
type Period = { from: string; to: string };
type Line = { label: string; revenue: number };
type Summary = {
  totals: { orders: number; units: number; revenue: number };
  best_month: { month: string; revenue: number } | null;
  top_products: Line[];
  top_customers: Line[];
};
/** A report as get_report_status describes it. */
type Report = {
  report_id: string;
  period: Period;
  status: "running" | "awaiting_approval" | "published" | "refused" | "expired" | "failed" | "cancelled";
  stage: string;
  pages_read: number;
  pages_total: number | null;
  orders_total: number | null;
  error: string | null;
  summary: Summary | null;
};
/** start_sales_report / generate_sales_report (plain answer), or a task's result. */
type Opened = { report_id?: string; period?: Period; summary?: Summary; reports?: Report[] };

const POLL_MS = 3_000;
/** Stop asking after this many checks (about 20 minutes): the model can always ask again. */
const MAX_POLLS = 400;

function TaskStatus() {
  const { app, data, error } = useStockroomApp<Opened>("Stockroom TaskStatus");
  const [report, setReport] = useState<Report | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const polls = useRef(0);

  const reportId = data?.reports?.[0]?.report_id ?? data?.report_id ?? null;

  // Show what the tool already said, at once (a finished task's result has the summary).
  useEffect(() => {
    if (data?.reports?.[0]) setReport(data.reports[0]);
  }, [data]);

  // Ask the server how the report is going: now, then every few seconds while it is running.
  useEffect(() => {
    if (!app || !reportId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      polls.current += 1;
      try {
        const result = await app.callServerTool({ name: "get_report_status", arguments: { report_id: reportId } });
        if (stopped) return;
        if (result.isError) {
          setPollError(firstText(result.content) ?? "Couldn't check the report.");
        } else {
          setPollError(null);
          const latest = (result.structuredContent as { reports?: Report[] } | undefined)?.reports?.[0];
          if (latest) setReport(latest);
          if (latest && latest.status !== "running") return; // finished: stop asking
        }
      } catch {
        if (!stopped) setPollError("Couldn't reach the server; trying again.");
      }
      if (!stopped && polls.current < MAX_POLLS) timer = setTimeout(check, POLL_MS);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [app, reportId]);

  if (error) return <p className="sr-card sr-error" role="alert">{error}</p>;
  if (!reportId) return <p className="sr-muted">Loading report…</p>;

  const period = report?.period ?? data?.period;
  const summary = report?.summary ?? data?.summary ?? null;
  const badge = badgeFor(report, Boolean(summary));
  return (
    <div className="sr-card status">
      <div className="status-head">
        <div>
          <h1>Sales report</h1>
          {period && <div className="sr-muted">{period.from} to {period.to}</div>}
        </div>
        <span className="badge" data-tone={badge.tone}>{badge.label}</span>
      </div>

      {/* Polite live region: screen readers hear progress without being interrupted. */}
      <div aria-live="polite">
        {report?.status === "running" && <Progress report={report} />}
        {report && report.status !== "running" && !summary && <p className="sr-error note">{report.error ?? "The report wasn't built."}</p>}
      </div>

      {summary && <Built summary={summary} status={report?.status ?? null} />}
      {pollError && <p className="sr-error note" role="alert">{pollError}</p>}
    </div>
  );
}

/** Progress while the report is being built. */
function Progress({ report }: { report: Report }) {
  if (report.stage === "awaiting_confirmation") {
    return (
      <p className="note">
        This report covers more than a year{report.orders_total !== null ? ` (${formatCount(report.orders_total)} orders)` : ""}. Confirm its size in the chat to build it.
      </p>
    );
  }
  const total = report.pages_total;
  const share = total ? Math.min(1, report.pages_read / total) : null;
  const text =
    report.stage === "reading"
      ? `Reading orders: page ${report.pages_read}${total ? ` of ${total}` : ""}${report.orders_total !== null ? ` (${formatCount(report.orders_total)} orders)` : ""}`
      : report.stage === "computing" || report.stage === "saving"
        ? "Adding up the totals"
        : "Getting started";
  return (
    <div className="progress">
      <div
        className="track"
        role="progressbar"
        aria-label="Report progress"
        aria-valuemin={0}
        aria-valuemax={total ?? undefined}
        aria-valuenow={share === null ? undefined : report.pages_read}
      >
        <div className={`fill${share === null ? " unknown" : ""}`} style={share === null ? undefined : { width: `${Math.max(share * 100, 3)}%` }} />
      </div>
      <span className="sr-muted note">{text}…</span>
    </div>
  );
}

/** The finished report: totals, best month, top products and customers. */
function Built({ summary, status }: { summary: Summary; status: Report["status"] | null }) {
  return (
    <>
      <div>
        <div className="big">{formatMoney(summary.totals.revenue)}</div>
        <div className="sr-muted">
          {formatCount(summary.totals.orders)} orders · {formatCount(summary.totals.units)} units
          {summary.best_month && ` · best month ${summary.best_month.month} (${formatMoney(summary.best_month.revenue)})`}
        </div>
      </div>
      <div className="lists">
        <Ranked title="Top products" lines={summary.top_products} />
        <Ranked title="Top customers" lines={summary.top_customers} />
      </div>
      {status === "awaiting_approval" && <p className="sr-muted note">A company admin approves it before it is published.</p>}
    </>
  );
}

function Ranked({ title, lines }: { title: string; lines: Line[] }) {
  if (lines.length === 0) return null;
  const max = Math.max(...lines.map((l) => l.revenue), 1);
  return (
    <section>
      <h2>{title}</h2>
      <ol className="ranked">
        {lines.map((l) => (
          <li key={l.label}>
            <div className="row">
              <span className="name">{l.label}</span>
              <span className="value">{formatMoney(l.revenue)}</span>
            </div>
            <div className="track" aria-hidden="true">
              <div className="fill" style={{ width: `${(l.revenue / max) * 100}%` }} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function badgeFor(report: Report | null, built: boolean): { label: string; tone: "busy" | "ask" | "done" | "bad" } {
  if (!report) return built ? { label: "Built", tone: "done" } : { label: "Starting", tone: "busy" };
  switch (report.status) {
    case "running":
      return report.stage === "awaiting_confirmation" ? { label: "Needs your confirmation", tone: "ask" } : { label: "Building", tone: "busy" };
    case "awaiting_approval":
      return { label: "Built · awaiting approval", tone: "done" };
    case "published":
      return { label: "Published", tone: "done" };
    case "expired":
      return built ? { label: "Built · approval expired", tone: "done" } : { label: "Expired", tone: "bad" };
    case "cancelled":
      return { label: "Cancelled", tone: "bad" };
    default:
      return { label: report.status === "refused" ? "Refused" : "Failed", tone: "bad" };
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
