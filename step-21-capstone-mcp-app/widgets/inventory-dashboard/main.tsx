import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useWidgetApp } from "../shared/app";
import { DataTable, Fallback, MetricList, Notice, WidgetFrame } from "../shared/components";
import type { WidgetColumn, WidgetMetric, WidgetRow } from "../shared/contract";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type DashboardPage = { metrics: WidgetMetric[]; movements: WidgetRow[] };

const MOVEMENT_COLUMNS: WidgetColumn[] = [
  { key: "sku", label: "SKU" },
  { key: "delta", label: "Delta", align: "right" },
  { key: "reason", label: "Reason" },
  { key: "location_name", label: "Location" },
  { key: "occurred_at", label: "When" }
];

function readDashboard(raw: Record<string, unknown>): DashboardPage | null {
  if (typeof raw.product_count !== "number" || typeof raw.low_stock_count !== "number") return null;
  return {
    metrics: [
      { label: "Products", value: raw.product_count },
      { label: "Low stock", value: raw.low_stock_count },
      { label: "Open purchase orders", value: typeof raw.open_po_count === "number" ? raw.open_po_count : 0 },
      { label: "Stock value", value: typeof raw.stock_value === "string" ? raw.stock_value : String(raw.stock_value ?? "0") }
    ],
    movements: Array.isArray(raw.recent_movements) ? (raw.recent_movements as WidgetRow[]) : []
  };
}

function InventoryDashboardWidget() {
  const [page, setPage] = useState<DashboardPage | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { isConnected, error } = useWidgetApp((result) => {
    if (result.isError) { setToolError(textOf(result) ?? "The tool could not run."); return; }
    const next = readStructured(result, readDashboard);
    if (!next) { setFallback(textOf(result) ?? "No dashboard data in this result."); return; }
    setPage(next); setFallback(null); setToolError(null);
  });

  if (error) return <Notice tone="error">Could not connect to the host: {error.message}</Notice>;
  if (!isConnected) return <Notice>Connecting to the host...</Notice>;
  if (fallback) return <Fallback text={fallback} />;
  if (!page) return <Notice>Waiting for data...</Notice>;

  return (
    <WidgetFrame title="Inventory dashboard" subtitle="Signed-in company only" label="Inventory dashboard">
      {toolError ? <Notice tone="error" role="alert">{toolError}</Notice> : null}
      <MetricList metrics={page.metrics} />
      <h2>Recent stock movements</h2>
      <DataTable columns={MOVEMENT_COLUMNS} rows={page.movements} empty="No stock movements recorded yet." />
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<InventoryDashboardWidget />);
