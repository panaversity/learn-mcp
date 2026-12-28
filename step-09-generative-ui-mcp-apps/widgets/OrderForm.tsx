// OrderForm widget (React). Fixed screen; model picks it. Calls create_order FROM INSIDE the widget via host app.callServerTool.
// Server re-checks caller company + RLS + validation; no org/user field; no client-specific API. Accessible form + status.
import { useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { createApp } from "./shared.js";

const app = createApp("order-form");

function OrderForm() {
  const [customerId, setCustomerId] = useState("");
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg("");
    try {
      // call back through host; SERVER re-checks company + RLS; NO org_id sent; same tool as model would call
      const res = await app.callServerTool({
        name: "create_order",
        arguments: { customer_id: customerId, items: [{ product_id: productId, quantity: Number(quantity) }] },
      });
      const first = res?.content?.[0];
      const text = first && first.type === "text" ? first.text : "";
      setMsg(res?.isError ? `Error: ${text || "could not create"}` : "Created order.");
    } catch {
      setMsg("Error: could not create order.");
    } finally { setBusy(false); }
  }

  return (
    <form aria-label="Create order" onSubmit={onSubmit}>
      <label>Customer <input name="customer_id" required maxLength={200} value={customerId} onChange={(e) => setCustomerId(e.target.value)} /></label>
      <label>Product <input name="product_id" required maxLength={200} value={productId} onChange={(e) => setProductId(e.target.value)} /></label>
      <label>Quantity <input name="quantity" type="number" min={1} step={1} required value={quantity} onChange={(e) => setQuantity(e.target.value)} /></label>
      <button type="submit" disabled={busy}>Create order</button>
      <p role="status">{msg}</p>
    </form>
  );
}

app.ontoolresult = () => { /* the form takes explicit user input; no product list is needed */ };
const root = createRoot(document.getElementById("root")!);
root.render(<OrderForm />);
await app.connect();

