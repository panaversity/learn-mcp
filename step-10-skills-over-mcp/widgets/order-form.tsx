import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";

// Rendered for new_order_form. Unlike OrdersTable/SalesChart (which only
// display what their linked tool already returned), this widget calls a
// DIFFERENT tool - create_order - back through the host once the user
// submits, via app.callServerTool. create_order itself re-checks the
// caller's company on every call (getTenantContext(), never a widget
// argument), so this widget can't create an order for any company but
// the one its own token was issued for, no matter what it sends.
interface ItemRow {
  productName: string;
  quantity: string;
}

function emptyItem(): ItemRow {
  return { productName: "", quantity: "1" };
}

function OrderForm() {
  const [customerName, setCustomerName] = useState("");
  const [orderDate, setOrderDate] = useState("");
  const [items, setItems] = useState<ItemRow[]>([emptyItem()]);
  const [status, setStatus] = useState<{ kind: "idle" | "submitting" | "ok" | "error"; message?: string }>({
    kind: "idle",
  });

  const { app, isConnected, error } = useApp({
    appInfo: { name: "OrderForm", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (app) => {
      app.ontoolresult = ({ structuredContent }) => {
        const today = (structuredContent as { today?: string } | undefined)?.today;
        if (today) setOrderDate(today);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  if (error) return <div className="state">Couldn't connect: {error.message}</div>;
  if (!isConnected) return <div className="state">Connecting…</div>;

  async function submit() {
    if (!app) return;
    setStatus({ kind: "submitting" });
    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: {
          customerName,
          orderDate: orderDate || undefined,
          items: items
            .filter((item) => item.productName.trim().length > 0)
            .map((item) => ({ productName: item.productName, quantity: Number(item.quantity) || 1 })),
        },
      });
      const text = result.content.find((c) => c.type === "text")?.text ?? "";
      if (result.isError) {
        setStatus({ kind: "error", message: text });
        return;
      }
      setStatus({ kind: "ok", message: text });
      app.sendMessage({ role: "user", content: [{ type: "text", text }] });
      setCustomerName("");
      setItems([emptyItem()]);
    } catch (err) {
      setStatus({ kind: "error", message: err instanceof Error ? err.message : "Something went wrong." });
    }
  }

  return (
    <div>
      <label className="field">
        Customer name
        <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="e.g. Priya Nair" />
      </label>
      <label className="field">
        Order date
        <input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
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
          disabled={status.kind === "submitting" || customerName.trim().length === 0}
        >
          {status.kind === "submitting" ? "Creating…" : "Create order"}
        </button>
      </div>
      {status.kind === "ok" && <div className="status ok">{status.message}</div>}
      {status.kind === "error" && <div className="status error">{status.message}</div>}
    </div>
  );
}

const styleTag = document.createElement("style");
styleTag.textContent = `
  html, body { margin: 0; background: transparent; color-scheme: light dark; font-family: system-ui, sans-serif; }
  #root { padding: 10px; font-size: 13px; }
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
  .state { padding: 12px; color: var(--color-text-secondary, #5a6270); font-size: 13px; }
`;
document.head.appendChild(styleTag);

createRoot(document.getElementById("root")!).render(<OrderForm />);
