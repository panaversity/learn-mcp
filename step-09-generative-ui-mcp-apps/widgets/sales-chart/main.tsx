import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { useWidgetApp } from "../shared/app";
import "../shared/styles.css";
import "./chart.css";

type SummaryRow = Record<string, string | number | null>;

type Summary = {
  groupBy: string;
  period: string;
  totals: { orderCount: number; unitsSold: number; totalRevenue: number };
  rows: SummaryRow[];
  truncated: boolean;
};

function textOf(result: CallToolResult): string | null {
  const first = result.content?.find((item) => item.type === "text");
  return first && first.type === "text" ? first.text : null;
}

function readSummary(result: CallToolResult): Summary | null {
  const structured = result.structuredContent as Partial<Summary> | undefined;
  if (!structured || !Array.isArray(structured.rows) || !structured.totals) return null;
  return {
    groupBy: String(structured.groupBy ?? "summary"),
    period: String(structured.period ?? ""),
    totals: structured.totals,
    rows: structured.rows,
    truncated: Boolean(structured.truncated)
  };
}

const LABEL_KEYS = ["month", "product", "customer"];

function labelOf(row: SummaryRow): string {
  for (const key of LABEL_KEYS) {
    const value = row[key];
    if (typeof value === "string") return value;
  }
  const first = Object.entries(row).find(
    ([key, value]) => typeof value === "string" && !/id$/i.test(key)
  );
  return first ? String(first[1]) : "Row";
}

function revenueOf(row: SummaryRow): number {
  const value = row.revenue;
  return typeof value === "number" ? value : 0;
}

function formatAmount(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

function SalesChart() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The sales summary tool could not run.");
      return;
    }
    const next = readSummary(result);
    if (!next) {
      setFallback(textOf(result) ?? "No summary data in this result.");
      return;
    }
    setSummary(next);
    setFallback(null);
    setToolError(null);
  });

  if (error) return <p className="notice notice-error">Could not connect to the host: {error.message}</p>;
  if (!isConnected) return <p className="notice">Connecting to the host...</p>;
  if (fallback) return <pre className="fallback">{fallback}</pre>;
  if (toolError) return <p className="notice notice-error" role="alert">{toolError}</p>;
  if (!summary) return <p className="notice">Waiting for the sales summary...</p>;

  const maxRevenue = Math.max(...summary.rows.map(revenueOf), 0);

  return (
    <section className="widget" aria-label="Sales summary chart">
      <header className="widget-header">
        <h1>Sales by {summary.groupBy}</h1>
        <p className="muted">{summary.period}</p>
      </header>
      <dl className="totals">
        <div>
          <dt>Revenue</dt>
          <dd>{formatAmount(summary.totals.totalRevenue)}</dd>
        </div>
        <div>
          <dt>Orders</dt>
          <dd>{summary.totals.orderCount}</dd>
        </div>
        <div>
          <dt>Units</dt>
          <dd>{summary.totals.unitsSold}</dd>
        </div>
      </dl>
      <ol className="bars" aria-label={`Revenue by ${summary.groupBy}`}>
        {summary.rows.map((row, index) => {
          const revenue = revenueOf(row);
          const width = maxRevenue > 0 ? Math.max(2, Math.round((revenue / maxRevenue) * 100)) : 0;
          return (
            <li key={`${labelOf(row)}-${index}`}>
              <span className="bar-label">{labelOf(row)}</span>
              <span className="bar-track" aria-hidden="true">
                <span className="bar-fill" style={{ width: `${width}%` }} />
              </span>
              <span className="bar-value">{formatAmount(revenue)}</span>
            </li>
          );
        })}
      </ol>
      {summary.truncated ? (
        <p className="muted">Only the first rows are shown. Ask for a narrower range to see the rest.</p>
      ) : null}
    </section>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<SalesChart />);
