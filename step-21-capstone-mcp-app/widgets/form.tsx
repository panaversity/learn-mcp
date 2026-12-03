import { createRoot } from "react-dom/client";
import { useState } from "react";
import { useWidgetData } from "./lib/useWidgetData";
import { StateMessage } from "./lib/components";
import { injectStyle } from "./lib/theme";

// Rendered for new_purchase_order_form. Unlike Table/KpiCard (which
// only display what their linked tool already returned), this widget
// calls a DIFFERENT tool - create_purchase_order - back through the
// host once the user submits, via app.callServerTool. That tool
// itself re-checks the caller's company on every call
// (getTenantContext(), never a widget argument), so this widget can't
// create a PO for any company but the one its own token was issued
// for, no matter what it sends.
interface ItemRow {
  productName: string;
  quantity: string;
}

function emptyItem(): ItemRow {
  return { productName: "", quantity: "1" };
}

function Form() {
  const { status, error, app } = useWidgetData<Record<string, never>>("Form");
  const [supplierName, setSupplierName] = useState("");
  const [items, setItems] = useState<ItemRow[]>([emptyItem()]);
  const [submitStatus, setSubmitStatus] = useState<{ kind: "idle" | "submitting" | "ok" | "error"; message?: string }>({
    kind: "idle",
  });

  if (status === "connecting" || status === "error") {
    return <StateMessage status={status} error={error} waitingText="Waiting for form data…" />;
  }

  async function submit() {
    if (!app) return;
    setSubmitStatus({ kind: "submitting" });
    try {
      const result = await app.callServerTool({
        name: "create_purchase_order",
        arguments: {
          supplierName,
          items: items
            .filter((item) => item.productName.trim().length > 0)
            .map((item) => ({ productName: item.productName, quantity: Number(item.quantity) || 1 })),
        },
      });
      const text = result.content.find((c) => c.type === "text")?.text ?? "";
      if (result.isError) {
        setSubmitStatus({ kind: "error", message: text });
        return;
      }
      setSubmitStatus({ kind: "ok", message: text });
      app.sendMessage({ role: "user", content: [{ type: "text", text }] });
      setSupplierName("");
      setItems([emptyItem()]);
    } catch (err) {
      setSubmitStatus({ kind: "error", message: err instanceof Error ? err.message : "Something went wrong." });
    }
  }

  return (
    <div>
      <label className="field">
        Supplier name
        <input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} placeholder="e.g. Acme Supply Co" />
      </label>
      <div className="items-label">Items</div>
      {items.map((item, i) => (
        <div className="item-row" key={i}>
          <input
            placeholder="Product name"
            value={item.productName}
            onChange={(e) => setItems(items.map((it, j) => (j === i ? { ...it, productName: e.target.value } : it)))}
          />
          <input
            type="number"
            min={1}
            value={item.quantity}
            onChange={(e) => setItems(items.map((it, j) => (j === i ? { ...it, quantity: e.target.value } : it)))}
          />
          <button
            type="button"
            className="remove"
            disabled={items.length === 1}
            onClick={() => setItems(items.filter((_, j) => j !== i))}
          >
            ✕
          </button>
        </div>
      ))}
      <button type="button" className="add" onClick={() => setItems([...items, emptyItem()])}>
        + Add item
      </button>
      <div className="submit-row">
        <button
          type="button"
          onClick={submit}
          disabled={submitStatus.kind === "submitting" || supplierName.trim().length === 0}
        >
          {submitStatus.kind === "submitting" ? "Creating…" : "Create purchase order"}
        </button>
      </div>
      {submitStatus.kind === "ok" && <div className="status ok">{submitStatus.message}</div>}
      {submitStatus.kind === "error" && <div className="status error">{submitStatus.message}</div>}
    </div>
  );
}

injectStyle(`
  .field { display: block; margin-bottom: 10px; color: var(--color-text-secondary, #5a6270); }
  .field input { display: block; width: 100%; margin-top: 4px; padding: 6px 8px; box-sizing: border-box;
    border: 1px solid var(--color-border-default, #e3e6ea); border-radius: 6px; font-size: 13px;
    color: var(--color-text-primary, #0f1111); background: transparent; }
  .items-label { color: var(--color-text-secondary, #5a6270); margin-bottom: 6px; }
  .item-row { display: grid; grid-template-columns: 1fr 70px 28px; gap: 6px; margin-bottom: 6px; }
  .item-row input { padding: 6px 8px; border: 1px solid var(--color-border-default, #e3e6ea); border-radius: 6px;
    font-size: 13px; color: var(--color-text-primary, #0f1111); background: transparent; }
  .remove { border: none; background: transparent; cursor: pointer; color: var(--color-text-secondary, #5a6270); }
  .remove:disabled { opacity: 0.3; cursor: default; }
  .add { border: none; background: transparent; color: var(--color-accent, #6a5acd); cursor: pointer; padding: 4px 0;
    font-size: 13px; margin-bottom: 10px; }
  .submit-row button { background: var(--color-accent, #6a5acd); color: white; border: none; border-radius: 6px;
    padding: 8px 14px; font-size: 13px; cursor: pointer; }
  .submit-row button:disabled { opacity: 0.5; cursor: default; }
  .status { margin-top: 10px; padding: 8px 10px; border-radius: 6px; font-size: 13px; }
  .status.ok { background: rgba(80, 180, 100, 0.15); color: #2a7a3f; }
  .status.error { background: rgba(220, 70, 70, 0.12); color: #a62b2b; }
`);

createRoot(document.getElementById("root")!).render(<Form />);
