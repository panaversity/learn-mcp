import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { useWidgetApp } from "../shared/app";
import { DataTable, MetricList, Notice, ProgressBar, StatusChip, WidgetFrame } from "../shared/components";
import { formatAmount } from "../shared/format";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type ReportSummary = {
  totals: { orderCount: number; unitsSold: number; revenue: number };
  monthCount: number;
  topProducts: Array<{ product: string; unitsSold: number; revenue: number }>;
  topCustomers: Array<{ customer: string; orders: number; unitsSold: number; revenue: number }>;
  truncated: boolean;
};

type ReportView = {
  kind: "report";
  runId: string;
  subtitle: string | null;
  status: string;
  step: string;
  progress: { pagesRead: number; ordersRead: number };
  summary: ReportSummary | null;
  refusalReason: string | null;
};

type ImportView = {
  kind: "import";
  importId: string;
  fileName: string | null;
  status: string;
  totalRows: number;
  rowsDone: number;
  rowsFailed: number;
  rowsPending: number;
  finished: boolean;
  refusedReason: string | null;
  failures: Array<{ rowNumber: number; reason: string }>;
  moreFailures: number;
  failureSummary: Array<{ reason: string; count: number }>;
};

type JobView = ReportView | ImportView;

const TERMINAL = new Set(["published", "refused", "expired", "cancelled"]);
const STOPPED = new Set(["refused", "expired", "cancelled"]);
const POLL_INTERVAL_MS = 3000;

/** The task handle is flat (taskId), the fallback result carries runId. */
function readTaskId(result: CallToolResult): string | null {
  const taskId = (result as CallToolResult & { taskId?: unknown }).taskId;
  if (typeof taskId === "string" && taskId) return taskId;
  const structured = result.structuredContent as { runId?: unknown } | undefined;
  return typeof structured?.runId === "string" ? structured.runId : null;
}

function readReport(raw: Record<string, unknown>): ReportView | null {
  if (typeof raw.runId !== "string" || typeof raw.reportStatus !== "string") return null;
  const summary = raw.summary as ReportSummary | null | undefined;
  const year = Number(raw.year ?? 0);
  const period = raw.period as { from?: string; to?: string } | null | undefined;
  return {
    kind: "report",
    runId: raw.runId,
    subtitle: period?.from && period?.to ? `${period.from} to ${period.to}` : year ? String(year) : null,
    status: raw.reportStatus,
    step: String(raw.currentStep ?? ""),
    progress: {
      pagesRead: Number((raw.progress as { pagesRead?: number } | undefined)?.pagesRead ?? 0),
      ordersRead: Number((raw.progress as { ordersRead?: number } | undefined)?.ordersRead ?? 0)
    },
    summary: summary
      ? {
          totals: summary.totals,
          monthCount: Number(summary.monthCount ?? 0),
          topProducts: Array.isArray(summary.topProducts) ? summary.topProducts : [],
          topCustomers: Array.isArray(summary.topCustomers) ? summary.topCustomers : [],
          truncated: Boolean(summary.truncated)
        }
      : null,
    refusalReason: typeof raw.refusalReason === "string" ? raw.refusalReason : null
  };
}

function readImport(raw: Record<string, unknown>): ImportView | null {
  if (typeof raw.importId !== "string") return null;
  return {
    kind: "import",
    importId: raw.importId,
    fileName: typeof raw.fileName === "string" ? raw.fileName : null,
    status: String(raw.status ?? "unknown"),
    totalRows: Number(raw.totalRows ?? 0),
    rowsDone: Number(raw.rowsDone ?? 0),
    rowsFailed: Number(raw.rowsFailed ?? 0),
    rowsPending: Number(raw.rowsPending ?? 0),
    finished: raw.finished === true,
    refusedReason: typeof raw.refusedReason === "string" ? raw.refusedReason : null,
    failures: Array.isArray(raw.failures) ? (raw.failures as ImportView["failures"]) : [],
    moreFailures: Number(raw.moreFailures ?? 0),
    failureSummary: Array.isArray(raw.failureSummary) ? (raw.failureSummary as ImportView["failureSummary"]) : []
  };
}

/** One report primitive for durable jobs: a sales report or a bulk import. */
function readJob(raw: Record<string, unknown>): JobView | null {
  return readImport(raw) ?? readReport(raw);
}

function ReportWidget() {
  const [taskId, setTaskId] = useState<string | null>(null);
  const [view, setView] = useState<JobView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { app, isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The report tool could not run.");
      return;
    }
    const job = readStructured(result, readJob);
    if (job) {
      setView(job);
      setToolError(null);
      return;
    }
    const id = readTaskId(result);
    if (!id) {
      setNotice(textOf(result) ?? "No report task in this result.");
      return;
    }
    setTaskId(id);
    setToolError(null);
  });

  // A started report keeps itself current: the host runs get_report_status as
  // the signed-in user, so the same tenant checks apply, and polling stops at
  // a terminal status. Imports are read once, so they never poll.
  useEffect(() => {
    if (!app || !isConnected || !taskId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      try {
        const result = await app.callServerTool({ name: "get_report_status", arguments: { runId: taskId } });
        if (stopped) return;
        if (result.isError) {
          setPollError(textOf(result) ?? "Could not read the report status.");
          return;
        }
        const next = readStructured(result, readJob);
        if (next) {
          setView(next);
          setPollError(null);
          if (next.kind === "report" && TERMINAL.has(next.status)) return;
        }
      } catch {
        if (stopped) return;
        setPollError("Could not reach the report status tool.");
      }
      if (!stopped) timer = setTimeout(tick, POLL_INTERVAL_MS);
    };

    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [app, isConnected, taskId]);

  if (error) return <Notice tone="error">Could not connect to the host: {error.message}</Notice>;
  if (!isConnected) return <Notice>Connecting to the host...</Notice>;
  if (toolError) return <Notice tone="error" role="alert">{toolError}</Notice>;
  if (!view) {
    if (taskId) return <Notice>Starting report {taskId}...</Notice>;
    return <Notice>{notice ?? "Waiting for the report task..."}</Notice>;
  }

  if (view.kind === "import") {
    const percent = view.totalRows > 0 ? ((view.rowsDone + view.rowsFailed) / view.totalRows) * 100 : 0;
    return (
      <WidgetFrame title="Bulk import" subtitle={view.fileName ?? view.importId} label="Bulk import status">
        <div className="status-row">
          <StatusChip status={view.status} tone={view.finished ? (view.rowsFailed > 0 ? "stopped" : "done") : "running"} />
          <p className="muted">
            {view.rowsDone} done, {view.rowsFailed} failed, {view.rowsPending} pending of {view.totalRows}
          </p>
        </div>
        <ProgressBar percent={percent} done={view.finished} />
        {view.refusedReason ? <Notice tone="error">{view.refusedReason}</Notice> : null}
        {view.failureSummary.length > 0 ? (
          <>
            <h2 className="section-title">Why rows failed</h2>
            <ul className="report-list">
              {view.failureSummary.map((group) => (
                <li key={group.reason}>
                  <span>{group.reason}</span>
                  <span className="amount">{group.count}</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {view.failures.length > 0 ? (
          <>
            <h2 className="section-title">Failed rows</h2>
            <DataTable
              columns={[
                { key: "rowNumber", label: "Row", align: "right" },
                { key: "reason", label: "Reason", wrap: true }
              ]}
              rows={view.failures}
            />
            {view.moreFailures > 0 ? <p className="muted">...and {view.moreFailures} more failed row(s).</p> : null}
          </>
        ) : null}
      </WidgetFrame>
    );
  }

  const finished = view.status === "published";
  const stopped = STOPPED.has(view.status);
  return (
    <WidgetFrame title="Sales report" subtitle={view.subtitle ?? view.runId} label="Sales report task">
      <div className="status-row">
        <StatusChip status={view.status} tone={finished ? "done" : stopped ? "stopped" : "running"} />
        <p className="muted">{view.step}</p>
      </div>
      <ProgressBar indeterminate={!finished && !stopped} done={finished} />
      <MetricList
        metrics={[
          { label: "Pages read", value: view.progress.pagesRead },
          { label: "Orders read", value: view.progress.ordersRead }
        ]}
      />
      {view.status === "awaiting_confirmation" ? <Notice>Waiting for you to confirm this larger report in the chat.</Notice> : null}
      {view.status === "awaiting_approval" ? <Notice>Waiting for a manager's approval.</Notice> : null}
      {view.refusalReason ? <Notice tone="error">{view.refusalReason}</Notice> : null}
      {pollError ? <Notice tone="error" role="alert">{pollError}</Notice> : null}

      {finished && view.summary ? (
        <>
          <h2 className="section-title">Report ({view.summary.monthCount} month(s))</h2>
          <MetricList
            metrics={[
              { label: "Orders", value: view.summary.totals.orderCount },
              { label: "Units", value: view.summary.totals.unitsSold },
              { label: "Revenue", value: view.summary.totals.revenue }
            ]}
          />
          <h2 className="section-title">Top products</h2>
          <ul className="report-list">
            {view.summary.topProducts.map((product) => (
              <li key={product.product}>
                <span>{product.product}</span>
                <span className="amount">{product.unitsSold} unit(s) · {formatAmount(product.revenue)}</span>
              </li>
            ))}
          </ul>
          <h2 className="section-title">Top customers</h2>
          <ul className="report-list">
            {view.summary.topCustomers.map((customer) => (
              <li key={customer.customer}>
                <span>{customer.customer}</span>
                <span className="amount">{customer.orders} order(s) · {formatAmount(customer.revenue)}</span>
              </li>
            ))}
          </ul>
          {view.summary.truncated ? (
            <p className="muted">The report hit its page limit, so some orders are not included.</p>
          ) : null}
        </>
      ) : null}
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<ReportWidget />);
