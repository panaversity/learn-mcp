import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "./sales-chart.css";
import { formatCount, formatMoney } from "../shared/format";
import { firstText, useStockroomApp } from "../shared/use-stockroom-app";

// The shape of get_sales_summary's structuredContent (its outputSchema).
type Grouping = "month" | "product" | "customer";
type Group = { label: string; detail: string | null; orders: number; units: number; revenue: number };
type Summary = {
  group_by: Grouping;
  groups: Group[];
  groups_not_shown: number;
  totals: { orders: number; units: number; revenue: number };
};

const TABS: { key: Grouping; label: string }[] = [
  { key: "month", label: "By month" },
  { key: "product", label: "By product" },
  { key: "customer", label: "By customer" },
];

function SalesChart() {
  const { app, data, input, error } = useStockroomApp<Summary>("Stockroom SalesChart");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [switching, setSwitching] = useState<Grouping | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  useEffect(() => {
    if (data) setSummary(data);
  }, [data]);

  // Widget -> server: the same question grouped another way. Same date range
  // and limit as the model's call, through the host, with the user's token.
  async function regroup(group_by: Grouping) {
    if (!app || summary?.group_by === group_by) return;
    setSwitching(group_by);
    setSwitchError(null);
    try {
      const result = await app.callServerTool({ name: "get_sales_summary", arguments: { ...(input ?? {}), group_by } });
      if (result.isError) setSwitchError(firstText(result.content) ?? "Couldn't load that view.");
      else setSummary(result.structuredContent as Summary);
    } catch {
      setSwitchError("Couldn't reach the server. Try again in a moment.");
    } finally {
      setSwitching(null);
    }
  }

  if (error) return <p className="sr-card sr-error" role="alert">{error}</p>;
  if (!summary) return <p className="sr-muted">Loading sales…</p>;

  const range = describeRange(input);
  return (
    <div className="sr-card chart">
      <div className="chart-head">
        <div>
          <div className="big">{formatMoney(summary.totals.revenue)}</div>
          <div className="sr-muted">
            {formatCount(summary.totals.orders)} orders · {formatCount(summary.totals.units)} units{range && ` · ${range}`}
          </div>
        </div>
        <div className="tabs" role="group" aria-label="Group sales">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={summary.group_by === t.key}
              disabled={switching !== null}
              onClick={() => regroup(t.key)}
            >
              {switching === t.key ? "Loading…" : t.label}
            </button>
          ))}
        </div>
      </div>
      {switchError && <p className="sr-error" role="alert">{switchError}</p>}
      {summary.groups.length === 0 ? (
        <p className="sr-muted">No sales in this period.</p>
      ) : summary.group_by === "month" ? (
        <MonthColumns groups={summary.groups} />
      ) : (
        <RankedBars groups={summary.groups} />
      )}
      {summary.groups_not_shown > 0 && (
        <p className="sr-muted note">
          {summary.groups_not_shown} more {summary.group_by === "month" ? "earlier months" : `${summary.group_by}s`} not shown; the total includes them.
        </p>
      )}
    </div>
  );
}

/** Revenue per month as columns, oldest to newest: a hand-drawn SVG, no chart library. */
function MonthColumns({ groups }: { groups: Group[] }) {
  const width = 640;
  const height = 220;
  const pad = { top: 12, bottom: 28, left: 8, right: 8 };
  const max = Math.max(...groups.map((g) => g.revenue), 1);
  const slot = (width - pad.left - pad.right) / groups.length;
  const bar = Math.min(48, slot * 0.7);
  const plot = height - pad.top - pad.bottom;
  const best = groups.reduce((a, b) => (b.revenue > a.revenue ? b : a));
  return (
    <svg
      className="columns"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Revenue per month from ${groups[0]!.label} to ${groups.at(-1)!.label}. Highest: ${best.label}, ${formatMoney(best.revenue)}.`}
    >
      <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="axis" />
      {groups.map((g, i) => {
        const h = (g.revenue / max) * plot;
        const x = pad.left + i * slot + (slot - bar) / 2;
        return (
          <g key={g.label}>
            <rect x={x} y={height - pad.bottom - h} width={bar} height={Math.max(h, 1)} rx={3} className="bar">
              <title>{`${g.label}: ${formatMoney(g.revenue)}, ${g.orders} orders, ${g.units} units`}</title>
            </rect>
            <text x={x + bar / 2} y={height - 10} textAnchor="middle" className="tick">
              {shortMonth(g.label)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Products or customers, biggest first, as labelled horizontal bars (plain HTML, so it reads well to screen readers). */
function RankedBars({ groups }: { groups: Group[] }) {
  const max = Math.max(...groups.map((g) => g.revenue), 1);
  return (
    <ol className="ranked">
      {groups.map((g) => (
        <li key={`${g.label}|${g.detail ?? ""}`}>
          <div className="row">
            <span className="name">
              {g.label}
              {g.detail && <span className="sr-muted"> · {g.detail}</span>}
            </span>
            <span className="value">{formatMoney(g.revenue)}</span>
          </div>
          <div className="track" aria-hidden="true">
            <div className="fill" style={{ width: `${(g.revenue / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ol>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11" -> "Nov 26". */
function shortMonth(label: string): string {
  const [year, month] = label.split("-");
  const name = MONTHS[Number(month) - 1];
  return name && year ? `${name} ${year.slice(2)}` : label;
}

function describeRange(input: Record<string, unknown> | null): string {
  const from = typeof input?.from === "string" ? input.from : null;
  const to = typeof input?.to === "string" ? input.to : null;
  if (from && to) return `${from} to ${to}`;
  if (from) return `since ${from}`;
  if (to) return `until ${to}`;
  return "";
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
