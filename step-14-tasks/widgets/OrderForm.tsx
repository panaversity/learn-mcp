// OrderForm widget. Fixed screen; model picks it. Calls create_order FROM INSIDE the widget via host app.callServerTool.
// Server re-checks caller company + RLS + validation; no org/user field; no client-specific API. Accessible form + error.
import { createApp, esc } from "./shared.js";
const app = createApp("order-form"); const root = document.getElementById("root")!;
await app.connect();
let products: Array<{ product_id: string; name: string }> = [];
app.ontoolresult = ({ content }: any) => { /* could prefill products; keep payload small */ };
root.innerHTML = `<form id="f" aria-label="Create order">
  <label>Customer <input name="customer_id" required maxlength="200"></label>
  <label>Product <input name="product_id" required maxlength="200"></label>
  <label>Quantity <input name="quantity" type="number" min="1" step="1" value="1" required></label>
  <button type="submit">Create order</button><p id="msg" role="status"></p></form>`;
(document.getElementById("f") as HTMLFormElement).addEventListener("submit", async (e) => {
  e.preventDefault(); const fd = new FormData(e.target as HTMLFormElement); const msg = document.getElementById("msg")!;
  try {
    // call back through host; SERVER re-checks company + RLS; NO org_id sent; same tool as model would call
    const res: any = await (app as any).callServerTool({
      name: "create_order",
      arguments: { customer_id: String(fd.get("customer_id")), items: [{ product_id: String(fd.get("product_id")), quantity: Number(fd.get("quantity")) }] },
    });
    msg.textContent = res?.isError ? `Error: ${res.content?.[0]?.text ?? "could not create"}` : `Created order.`;
  } catch { msg.textContent = `Error: could not create order.`; }
});
