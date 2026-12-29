import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useWidgetApp } from "../shared/app";
import { Fallback, Notice, WidgetFrame } from "../shared/components";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type ReorderItem = {
  product_id: string;
  name: string;
  sku: string;
  supplier_id: string;
  supplier_name?: string;
  on_hand: number;
  reorder_point: number;
  suggested_quantity: number;
  unit_cost?: string | number;
};

function readReorderPage(raw: Record<string, unknown>): { items: ReorderItem[]; quantities: Record<string, number> } | null {
  const source = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.products) ? raw.products : null;
  if (!source) return null;
  const items = source
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object")
    .map((item) => ({
      product_id: String(item.product_id ?? item.productId ?? ""),
      name: String(item.name ?? ""),
      sku: String(item.sku ?? ""),
      supplier_id: String(item.supplier_id ?? item.supplierId ?? ""),
      supplier_name: typeof item.supplier_name === "string" ? item.supplier_name : undefined,
      on_hand: Number(item.on_hand ?? item.onHand ?? 0),
      reorder_point: Number(item.reorder_point ?? item.reorderPoint ?? 0),
      suggested_quantity: Number(item.suggested_quantity ?? item.suggestedQuantity ?? Math.max(1, Number(item.reorder_point ?? item.reorderPoint ?? 0) - Number(item.on_hand ?? item.onHand ?? 0))),
      unit_cost: typeof item.unit_cost === "string" || typeof item.unit_cost === "number" ? item.unit_cost : undefined
    }))
    .filter((item) => item.product_id && item.supplier_id);
  if (items.length === 0) return null;
  const quantities: Record<string, number> = {};
  for (const item of items) quantities[item.product_id] = Math.max(1, item.suggested_quantity || 1);
  return { items, quantities };
}

function ReorderFormWidget() {
  const [page, setPage] = useState<{ items: ReorderItem[]; quantities: Record<string, number> } | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<string | null>(null);

  const { app, isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The tool could not run.");
      return;
    }
    const next = readStructured(result, readReorderPage);
    if (!next) {
      setFallback(textOf(result) ?? "No reorder items in this result.");
      return;
    }
    setPage(next);
    setFallback(null);
    setToolError(null);
    setSubmitted(null);
  });

  function setQuantity(productId: string, value: number) {
    setPage((current) => (current ? { ...current, quantities: { ...current.quantities, [productId]: value } } : current));
  }

  async function submit() {
    if (!app || !page) return;
    const supplierIds = new Set(page.items.map((item) => item.supplier_id));
    if (supplierIds.size !== 1) {
      setToolError("Pick items from one supplier at a time before creating a purchase order.");
      return;
    }
    const lines = page.items
      .map((item) => ({
        productId: item.product_id,
        quantity: Math.max(0, Math.trunc(page.quantities[item.product_id] ?? 0)),
        unitCost: Number(item.unit_cost ?? 0)
      }))
      .filter((line) => line.quantity > 0);
    if (lines.length === 0) {
      setToolError("Enter a quantity greater than zero for at least one item.");
      return;
    }
    setSubmitting(true);
    setToolError(null);
    try {
      const result = await app.callServerTool({ name: "create_purchase_order", arguments: { supplierId: [...supplierIds][0], lines } });
      if (result.isError) {
        setToolError(textOf(result) ?? "Could not create the purchase order.");
        return;
      }
      setSubmitted(textOf(result) ?? "Purchase order created.");
    } catch {
      setToolError("Could not create the purchase order.");
    } finally {
      setSubmitting(false);
    }
  }

  if (error) return <Notice tone="error">Could not connect to the host: {error.message}</Notice>;
  if (!isConnected) return <Notice>Connecting to the host...</Notice>;
  if (fallback) return <Fallback text={fallback} />;
  if (!page) return <Notice>Waiting for low-stock items...</Notice>;

  return (
    <WidgetFrame title="Reorder items" subtitle="Choose quantities, then create a purchase order" label="Reorder form">
      {toolError ? <Notice tone="error" role="alert">{toolError}</Notice> : null}
      {submitted ? <Notice tone="info" role="status">{submitted}</Notice> : null}
      <table>
        <thead>
          <tr><th scope="col">SKU</th><th scope="col">Product</th><th scope="col">Supplier</th><th scope="col" className="numeric">On hand</th><th scope="col" className="numeric">Reorder point</th><th scope="col" className="numeric">Order qty</th></tr>
        </thead>
        <tbody>
          {page.items.map((item) => (
            <tr key={item.product_id}>
              <td>{item.sku}</td><td>{item.name}</td><td>{item.supplier_name ?? item.supplier_id}</td>
              <td className="numeric">{item.on_hand}</td><td className="numeric">{item.reorder_point}</td>
              <td className="numeric"><input type="number" min={0} max={100000} value={page.quantities[item.product_id] ?? 0} onChange={(e) => setQuantity(item.product_id, Math.max(0, Number(e.target.value)))} aria-label={`Order quantity for ${item.name}`} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <footer className="widget-footer"><button type="button" onClick={submit} disabled={submitting}>{submitting ? "Creating..." : "Create purchase order"}</button></footer>
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<ReorderFormWidget />);
