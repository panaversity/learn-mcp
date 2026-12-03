import { createRoot } from "react-dom/client";
import { useWidgetData } from "./lib/useWidgetData";
import { StateMessage } from "./lib/components";
import { injectStyle } from "./lib/theme";

// Rendered for get_sales_summary. Its three groupBy options return
// different columns (month -> {month, revenue}, product/customer ->
// {name, revenue}) - this widget reads whichever label column is
// present, rather than assuming one shape, since it never knows in
// advance which groupBy the model picked.
interface SalesSummaryResult {
  groupBy: string;
  rows: Array<Record<string, unknown>>;
}

function labelFor(row: Record<string, unknown>, groupBy: string): string {
  if (groupBy === "month") return String(row.month ?? "");
  return String(row.name ?? "");
}

function Chart() {
  const { status, error, data } = useWidgetData<SalesSummaryResult>("Chart");

  if (status !== "ready") return <StateMessage status={status} error={error} waitingText="Waiting for sales data…" />;
  if (data!.rows.length === 0) return <div className="state">No data yet.</div>;

  const { rows, groupBy } = data!;
  const values = rows.map((row) => Number(row.revenue ?? 0));
  const max = Math.max(...values, 1);

  return (
    <div>
      {rows.map((row, i) => {
        const label = labelFor(row, groupBy);
        const value = values[i]!;
        return (
          <div className="bar-row" key={label || i}>
            <div className="bar-label">{label}</div>
            <div className="bar-track">
              <div className="bar-fill" style={{ width: `${(value / max) * 100}%` }} />
            </div>
            <div className="bar-value">{value.toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
          </div>
        );
      })}
    </div>
  );
}

injectStyle(`
  .bar-row { display: grid; grid-template-columns: 110px 1fr 70px; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 13px; }
  .bar-label { color: var(--color-text-primary, #0f1111); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar-track { background: var(--color-border-default, #e3e6ea); border-radius: 4px; height: 14px; overflow: hidden; }
  .bar-fill { background: var(--color-accent, #6a5acd); height: 100%; border-radius: 4px; }
  .bar-value { text-align: right; color: var(--color-text-secondary, #5a6270); }
`);

createRoot(document.getElementById("root")!).render(<Chart />);
