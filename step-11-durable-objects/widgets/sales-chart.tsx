import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";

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

function SalesChart() {
  const [result, setResult] = useState<SalesSummaryResult | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "SalesChart", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (app) => {
      app.ontoolresult = ({ structuredContent }) => {
        if (structuredContent) setResult(structuredContent as SalesSummaryResult);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  if (error) return <div className="state">Couldn't connect: {error.message}</div>;
  if (!isConnected) return <div className="state">Connecting…</div>;
  if (!result) return <div className="state">Waiting for sales data…</div>;
  if (result.rows.length === 0) return <div className="state">No data yet.</div>;

  const values = result.rows.map((row) => Number(row.revenue ?? 0));
  const max = Math.max(...values, 1);

  return (
    <div>
      {result.rows.map((row, i) => {
        const label = labelFor(row, result.groupBy);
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

const styleTag = document.createElement("style");
styleTag.textContent = `
  html, body { margin: 0; background: transparent; color-scheme: light dark; font-family: system-ui, sans-serif; }
  #root { padding: 10px; }
  .bar-row { display: grid; grid-template-columns: 110px 1fr 70px; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 13px; }
  .bar-label { color: var(--color-text-primary, #0f1111); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar-track { background: var(--color-border-default, #e3e6ea); border-radius: 4px; height: 14px; overflow: hidden; }
  .bar-fill { background: var(--color-accent, #6a5acd); height: 100%; border-radius: 4px; }
  .bar-value { text-align: right; color: var(--color-text-secondary, #5a6270); }
  .state { padding: 12px; color: var(--color-text-secondary, #5a6270); font-size: 13px; }
`;
document.head.appendChild(styleTag);

createRoot(document.getElementById("root")!).render(<SalesChart />);
