import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useWidgetApp } from "../shared/app";
import { DataTable, Fallback, Notice, StatusChip, WidgetFrame } from "../shared/components";
import type { WidgetColumn, WidgetRow } from "../shared/contract";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type PoLine = { product_id: string; sku: string; name: string; quantity: number; unit_cost: string; line_total: string };
type PoPage = { po_id: string; supplier_name: string; status: string; total_amount: string; lines: PoLine[]; created_by?: string; approved_by?: string | null };

const LINE_COLUMNS: WidgetColumn[] = [
  { key: "sku", label: "SKU" },
  { key: "name", label: "Product" },
  { key: "quantity", label: "Qty", align: "right" },
  { key: "unit_cost", label: "Unit cost", align: "right" },
  { key: "line_total", label: "Line total", align: "right" }
];

function readPo(raw: Record<string, unknown>): PoPage | null {
  const source = raw.purchaseOrder && typeof raw.purchaseOrder === "object" ? (raw.purchaseOrder as Record<string, unknown>) : raw;
  if (typeof source.po_id !== "string") return null;
  const lines = Array.isArray(source.lines)
    ? (source.lines.filter((l): l is Record<string, unknown> => !!l && typeof l === "object").map((l) => ({
        product_id: String(l.product_id ?? ""),
        sku: String(l.sku ?? ""),
        name: String(l.name ?? l.productName ?? ""),
        quantity: Number(l.quantity ?? 0),
        unit_cost: String(l.unit_cost ?? l.unitCost ?? ""),
        line_total: String(l.line_total ?? l.lineTotal ?? "")
      })) as PoLine[])
    : [];
  return {
    po_id: String(source.po_id),
    supplier_name: typeof source.supplier_name === "string" ? source.supplier_name : String(source.supplierName ?? ""),
    status: typeof source.status === "string" ? source.status : "draft",
    total_amount: String(source.total_amount ?? source.totalAmount ?? "0"),
    lines,
    created_by: typeof source.created_by === "string" ? source.created_by : undefined,
    approved_by: typeof source.approved_by === "string" ? source.approved_by : null
  };
}

function PoCardWidget() {
  const [page, setPage] = useState<PoPage | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { app, isConnected, error } = useWidgetApp((result) => {
    if (result.isError) { setToolError(textOf(result) ?? "The tool could not run."); return; }
    const structured = (result.structuredContent as Record<string, unknown>) ?? {};
    const next = readPo(structured);
    if (!next) { setFallback(textOf(result) ?? "No purchase order in this result."); return; }
    setPage((current) => current && next.lines.length === 0 && next.po_id === current.po_id ? { ...current, status: next.status, total_amount: next.total_amount || current.total_amount } : next);
    setFallback(null); setToolError(null);
  });

  async function runTool(name: string, args: Record<string, unknown>) {
    if (!app) return;
    setBusy(true); setToolError(null);
    try {
      const result = await app.callServerTool({ name, arguments: args });
      if (result.isError) { setToolError(textOf(result) ?? "The action was refused."); return; }
      const structured = (result.structuredContent as Record<string, unknown>) ?? {};
      const next = readPo(structured);
      if (next) setPage((current) => current ? { ...current, ...next, lines: next.lines.length > 0 ? next.lines : current.lines } : next);
      else if (typeof structured.status === "string") setPage((current) => current ? { ...current, status: String(structured.status) } : current);
    } catch { setToolError("Could not run the action."); } finally { setBusy(false); }
  }

  if (error) return <Notice tone="error">Could not connect to the host: {error.message}</Notice>;
  if (!isConnected) return <Notice>Connecting to the host...</Notice>;
  if (fallback) return <Fallback text={fallback} />;
  if (!page) return <Notice>Waiting for a purchase order...</Notice>;

  const tone = page.status === "received" ? "done" : page.status === "cancelled" ? "stopped" : "running";
  return (
    <WidgetFrame title={`Purchase order ${page.po_id}`} subtitle={page.supplier_name || "Supplier"} label="Purchase order">
      <p><StatusChip status={page.status} tone={tone} /> <span className="muted">Total {page.total_amount}</span></p>
      {toolError ? <Notice tone="error" role="alert">{toolError}</Notice> : null}
      <DataTable columns={LINE_COLUMNS} rows={page.lines as unknown as WidgetRow[]} caption="Order lines" empty="No lines." />
      <footer className="widget-footer">
        {page.status === "draft" || page.status === "pending_approval" ? <button type="button" onClick={() => runTool("approve_purchase_order", { poId: page.po_id })} disabled={busy}>Approve</button> : null}
        {page.status === "approved" ? <span className="muted">To receive this PO, ask in chat to receive it into a location (the receive tool needs a location).</span> : null}
        {page.status !== "received" && page.status !== "cancelled" ? <button type="button" onClick={() => runTool("cancel_purchase_order", { poId: page.po_id })} disabled={busy}>Cancel</button> : null}
      </footer>
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<PoCardWidget />);
