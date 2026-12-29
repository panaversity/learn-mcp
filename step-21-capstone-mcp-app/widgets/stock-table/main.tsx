import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useWidgetApp } from "../shared/app";
import { DataTable, Fallback, Notice, WidgetFrame } from "../shared/components";
import type { WidgetColumn, WidgetRow } from "../shared/contract";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type TablePage = {
  title: string;
  caption: string;
  columns: WidgetColumn[];
  rows: WidgetRow[];
  empty: string;
};

const PRODUCT_COLUMNS: WidgetColumn[] = [
  { key: "sku", label: "SKU" },
  { key: "name", label: "Product" },
  { key: "supplier_name", label: "Supplier" },
  { key: "on_hand", label: "On hand", align: "right" },
  { key: "reorder_point", label: "Reorder point", align: "right" },
  { key: "status", label: "Status" }
];

const LOCATION_COLUMNS: WidgetColumn[] = [
  { key: "location_name", label: "Location" },
  { key: "on_hand", label: "On hand", align: "right" },
  { key: "reorder_point", label: "Reorder point", align: "right" },
  { key: "updated_at", label: "Updated" }
];

const SUPPLIER_COLUMNS: WidgetColumn[] = [
  { key: "name", label: "Supplier" },
  { key: "contact_email", label: "Contact" },
  { key: "lead_time_days", label: "Lead time (days)", align: "right" },
  { key: "product_count", label: "Products", align: "right" }
];

const PO_COLUMNS: WidgetColumn[] = [
  { key: "po_id", label: "PO" },
  { key: "supplier_name", label: "Supplier" },
  { key: "status", label: "Status" },
  { key: "line_count", label: "Lines", align: "right" },
  { key: "total_amount", label: "Total", align: "right" },
  { key: "created_at", label: "Created" }
];

function asRows(value: unknown): WidgetRow[] {
  return Array.isArray(value) ? (value.filter((v) => v && typeof v === "object") as WidgetRow[]) : [];
}

function readTable(raw: Record<string, unknown>): TablePage | null {
  if (Array.isArray(raw.products)) {
    const rows = asRows(raw.products).map((row) => ({
      ...row,
      status: row.low_stock ? "Low stock" : "OK"
    }));
    return { title: "Products and stock", caption: "Signed-in company only", columns: PRODUCT_COLUMNS, rows, empty: "No matching products." };
  }
  if (Array.isArray(raw.locations)) {
    const rows = asRows(raw.locations);
    const product = raw.product && typeof raw.product === "object" ? (raw.product as Record<string, unknown>) : null;
    const title = typeof product?.name === "string" ? `Stock: ${product.name}` : "Product stock";
    return { title, caption: "By location for the signed-in company", columns: LOCATION_COLUMNS, rows, empty: "No stock locations found." };
  }
  if (Array.isArray(raw.suppliers)) {
    return { title: "Suppliers", caption: "Signed-in company only", columns: SUPPLIER_COLUMNS, rows: asRows(raw.suppliers), empty: "No suppliers found." };
  }
  if (Array.isArray(raw.purchaseOrders)) {
    return { title: "Purchase orders", caption: "Signed-in company only", columns: PO_COLUMNS, rows: asRows(raw.purchaseOrders), empty: "No purchase orders found." };
  }
  // Legacy shape
  if (Array.isArray(raw.items)) {
    const rows = asRows(raw.items);
    const first = rows[0] ?? {};
    const columns = Object.keys(first).map((key) => ({ key, label: key.replace(/_/g, " "), align: typeof first[key] === "number" ? "right" as const : "left" as const }));
    return { title: "Records", caption: "Signed-in company only", columns, rows, empty: "No matching records." };
  }
  return null;
}

function StockTableWidget() {
  const [page, setPage] = useState<TablePage | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The tool could not run.");
      return;
    }
    const next = readStructured(result, readTable);
    if (!next) {
      setFallback(textOf(result) ?? "No table data in this result.");
      return;
    }
    setPage(next);
    setFallback(null);
    setToolError(null);
  });

  if (error) return <Notice tone="error">Could not connect to the host: {error.message}</Notice>;
  if (!isConnected) return <Notice>Connecting to the host...</Notice>;
  if (fallback) return <Fallback text={fallback} />;
  if (!page) return <Notice>Waiting for data...</Notice>;

  return (
    <WidgetFrame title={page.title} subtitle={`${page.rows.length} row(s)`} label={page.title}>
      {toolError ? <Notice tone="error" role="alert">{toolError}</Notice> : null}
      <DataTable columns={page.columns} rows={page.rows} caption={page.caption} empty={page.empty} />
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<StockTableWidget />);
