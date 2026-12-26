import type { ReactNode } from "react";
import type { WidgetColumn, WidgetMetric, WidgetRow, WidgetTarget } from "./contract";
import { formatAmount, formatPercent } from "./format";

/** The common shell: every widget has the same header and spacing. */
export function WidgetFrame({
  title,
  subtitle,
  label,
  children
}: {
  title: string;
  subtitle?: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <section className="widget" aria-label={label}>
      <header className="widget-header">
        <h1>{title}</h1>
        {subtitle ? <p className="muted">{subtitle}</p> : null}
      </header>
      {children}
    </section>
  );
}

export function Notice({
  tone = "info",
  role,
  children
}: {
  tone?: "info" | "error";
  role?: "alert" | "status";
  children: ReactNode;
}) {
  return <p className={`notice${tone === "error" ? " notice-error" : ""}`} role={role}>{children}</p>;
}

/** Plain text when the host does not render apps or the result has no known shape. */
export function Fallback({ text }: { text: string }) {
  return <pre className="fallback">{text}</pre>;
}

/** A row of numbers: the KPI card's body, and the totals above a chart. */
export function MetricList({ metrics, currency }: { metrics: WidgetMetric[]; currency?: string | null }) {
  return (
    <dl className="metrics">
      {metrics.map((metric) => (
        <div className="metric" key={metric.label}>
          <dt>{metric.label}</dt>
          <dd>
            <span className="metric-value">
              {typeof metric.value === "number" ? formatAmount(metric.value, currency) : metric.value}
            </span>
            {typeof metric.delta === "number" ? (
              <span className={`metric-delta ${metric.delta >= 0 ? "is-up" : "is-down"}`}>
                {formatPercent(metric.delta)}
              </span>
            ) : null}
            {metric.hint ? <span className="metric-hint">{metric.hint}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Progress against a target, for example this month's sales target. */
export function TargetBar({ target, currency }: { target: WidgetTarget; currency?: string | null }) {
  const percent = Math.max(0, Math.round(target.percent * 100));
  return (
    <div className="target">
      <div className="target-head">
        <span>{target.label}</span>
        <span className="muted">
          {formatAmount(target.current, currency)} of {formatAmount(target.target, currency)} ({percent}%)
        </span>
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={target.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(percent, 100)}
      >
        <span className="progress-fill" style={{ width: `${Math.min(percent, 100)}%` }} />
      </div>
    </div>
  );
}

/** Any rows and columns the tool returns, rendered as one table. */
export function DataTable({
  columns,
  rows,
  caption,
  empty = "No rows."
}: {
  columns: WidgetColumn[];
  rows: WidgetRow[];
  caption?: string;
  empty?: string;
}) {
  return (
    <table>
      {caption ? <caption>{caption}</caption> : null}
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} scope="col" className={column.align === "right" ? "numeric" : undefined}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={columns.length} className="muted">{empty}</td>
          </tr>
        ) : (
          rows.map((row, index) => (
            <tr key={index}>
              {columns.map((column) => {
                const value = row[column.key];
                const classes = [column.align === "right" ? "numeric" : "", column.wrap ? "wrap" : ""].filter(Boolean).join(" ");
                return (
                  <td key={column.key} className={classes || undefined}>
                    {value === null || value === undefined ? "" : String(value)}
                  </td>
                );
              })}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}

/** A horizontal bar per item, scaled to the largest value. */
export function BarList({
  items,
  caption,
  currency
}: {
  items: { label: string; value: number }[];
  caption?: string;
  currency?: string | null;
}) {
  const max = Math.max(...items.map((item) => item.value), 0);
  return (
    <ol className="bars" aria-label={caption}>
      {items.map((item, index) => {
        const width = max > 0 ? Math.max(2, Math.round((item.value / max) * 100)) : 0;
        return (
          <li key={`${item.label}-${index}`}>
            <span className="bar-label">{item.label}</span>
            <span className="bar-track" aria-hidden="true">
              <span className="bar-fill" style={{ width: `${width}%` }} />
            </span>
            <span className="bar-value">{formatAmount(item.value, currency)}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function StatusChip({ status, tone = "running" }: { status: string; tone?: "running" | "done" | "stopped" }) {
  const className = tone === "done" ? "status-chip is-done" : tone === "stopped" ? "status-chip is-stopped" : "status-chip";
  return <span className={className}>{status}</span>;
}

export function ProgressBar({
  percent,
  indeterminate = false,
  done = false
}: {
  percent?: number;
  indeterminate?: boolean;
  done?: boolean;
}) {
  const fillClass = done ? "progress-fill is-done" : indeterminate ? "progress-fill is-indeterminate" : "progress-fill";
  const style = indeterminate || percent === undefined ? undefined : { width: `${Math.max(0, Math.min(100, percent))}%` };
  return (
    <div className="progress-track" aria-hidden="true">
      <span className={fillClass} style={style} />
    </div>
  );
}
