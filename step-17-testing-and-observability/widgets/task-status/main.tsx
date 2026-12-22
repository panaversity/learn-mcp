import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { useWidgetApp } from "../shared/app";
import "../shared/styles.css";
import "./task-status.css";

type ReportSummary = {
  totals: { orderCount: number; unitsSold: number; revenue: number };
  monthCount: number;
  topProducts: Array<{ product: string; unitsSold: number; revenue: number }>;
  topCustomers: Array<{ customer: string; orders: number; unitsSold: number; revenue: number }>;
  truncated: boolean;
};

type StatusView = {
  runId: string;
  year: number;
  period: { from: string; to: string } | null;
  reportStatus: string;
  currentStep: string;
  progress: { pagesRead: number; ordersRead: number };
  refusalReason: string | null;
  summary: ReportSummary | null;
};

const TERMINAL = new Set(["published", "refused", "expired", "cancelled"]);
const STOPPED = new Set(["refused", "expired", "cancelled"]);
const POLL_INTERVAL_MS = 3000;

function textOf(result: CallToolResult): string | null {
  const first = result.content?.find((item) => item.type === "text");
  return first && first.type === "text" ? first.text : null;
}

/** The task handle is flat (taskId), the fallback result carries runId. */
function readTaskId(result: CallToolResult): string | null {
  const taskId = (result as CallToolResult & { taskId?: unknown }).taskId;
  if (typeof taskId === "string" && taskId) return taskId;
  const structured = result.structuredContent as { runId?: unknown } | undefined;
  return typeof structured?.runId === "string" ? structured.runId : null;
}

function readStatus(result: CallToolResult): StatusView | null {
  const structured = result.structuredContent as Partial<StatusView> | undefined;
  if (!structured || typeof structured.runId !== "string" || typeof structured.reportStatus !== "string") {
    return null;
  }
  const summary = structured.summary;
  return {
    runId: structured.runId,
    year: Number(structured.year ?? 0),
    period: structured.period ?? null,
    reportStatus: structured.reportStatus,
    currentStep: String(structured.currentStep ?? ""),
    progress: {
      pagesRead: Number(structured.progress?.pagesRead ?? 0),
      ordersRead: Number(structured.progress?.ordersRead ?? 0)
    },
    refusalReason: structured.refusalReason ?? null,
    summary: summary
      ? {
          totals: summary.totals,
          monthCount: Number(summary.monthCount ?? 0),
          topProducts: Array.isArray(summary.topProducts) ? summary.topProducts : [],
          topCustomers: Array.isArray(summary.topCustomers) ? summary.topCustomers : [],
          truncated: Boolean(summary.truncated)
        }
      : null
  };
}

function formatAmount(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

function TaskStatus() {
  const [taskId, setTaskId] = useState<string | null>(null);
  const [view, setView] = useState<StatusView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { app, isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The report tool could not run.");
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

  // The widget keeps itself current: the host runs get_report_status as the
  // signed-in user, so the same tenant checks apply, and polling stops as soon
  // as the report reaches a terminal status.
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
        const next = readStatus(result);
        if (next) {
          setView(next);
          setPollError(null);
          if (TERMINAL.has(next.reportStatus)) return;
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

  if (error) return <p className="notice notice-error">Could not connect to the host: {error.message}</p>;
  if (!isConnected) return <p className="notice">Connecting to the host...</p>;
  if (toolError) return <p className="notice notice-error" role="alert">{toolError}</p>;
  if (!taskId) return <p className="notice">{notice ?? "Waiting for the report task..."}</p>;
  if (!view) return <p className="notice">Starting report {taskId}...</p>;

  const finished = view.reportStatus === "published";
  const stopped = STOPPED.has(view.reportStatus);
  const chipClass = finished ? "status-chip is-done" : stopped ? "status-chip is-stopped" : "status-chip";
  const fillClass = finished ? "progress-fill is-done" : stopped ? "progress-fill" : "progress-fill is-indeterminate";

  return (
    <section className="widget" aria-label="Sales report task">
      <header className="widget-header">
        <h1>Sales report</h1>
        <p className="muted">{view.period ? `${view.period.from} to ${view.period.to}` : view.year}</p>
      </header>

      <div className="status-row">
        <span className={chipClass}>{view.reportStatus}</span>
        <p className="muted">{view.currentStep}</p>
      </div>

      <div className="progress-track" aria-hidden="true">
        <span className={fillClass} />
      </div>

      <dl className="counters">
        <div>
          <dt>Pages read</dt>
          <dd>{view.progress.pagesRead}</dd>
        </div>
        <div>
          <dt>Orders read</dt>
          <dd>{view.progress.ordersRead}</dd>
        </div>
      </dl>

      {view.reportStatus === "awaiting_confirmation" ? (
        <p className="notice">Waiting for you to confirm this larger report in the chat.</p>
      ) : null}
      {view.reportStatus === "awaiting_approval" ? <p className="notice">Waiting for a manager's approval.</p> : null}
      {view.refusalReason ? <p className="notice notice-error">{view.refusalReason}</p> : null}
      {pollError ? <p className="notice notice-error" role="alert">{pollError}</p> : null}

      {finished && view.summary ? (
        <>
          <h2 className="section-title">Report ({view.summary.monthCount} month(s))</h2>
          <dl className="counters">
            <div>
              <dt>Orders</dt>
              <dd>{view.summary.totals.orderCount}</dd>
            </div>
            <div>
              <dt>Units</dt>
              <dd>{view.summary.totals.unitsSold}</dd>
            </div>
            <div>
              <dt>Revenue</dt>
              <dd>{formatAmount(view.summary.totals.revenue)}</dd>
            </div>
          </dl>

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
    </section>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<TaskStatus />);
