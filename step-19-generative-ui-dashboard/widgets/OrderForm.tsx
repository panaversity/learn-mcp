// Order form widget: calls create_order through the host (app.callServerTool), exactly like the model would.
// The server re-checks the caller's company, role, validation and RLS; the form sends no org/user id.
import { useState, type FormEvent } from "react";
import { mountWidget, type WidgetProps } from "./shared.js";

function OrderForm({ app }: WidgetProps) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const res: any = await app.callServerTool({
        name: "create_order",
        arguments: {
          customer_id: String(form.get("customer_id")),
          items: [{ product_id: String(form.get("product_id")), quantity: Number(form.get("quantity")) }],
        },
      });
      setMessage(res?.isError ? `Error: ${res.content?.[0]?.text ?? "could not create order"}` : "Created order.");
    } catch {
      setMessage("Error: could not create order.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form id="f" aria-label="Create order" onSubmit={submit}>
      <label>Customer <input name="customer_id" required maxLength={200} /></label>
      <label>Product <input name="product_id" required maxLength={200} /></label>
      <label>Quantity <input name="quantity" type="number" min={1} step={1} defaultValue={1} required /></label>
      <button type="submit" disabled={busy}>{busy ? "Creating…" : "Create order"}</button>
      <p id="msg" role="status">{message}</p>
    </form>
  );
}

await mountWidget("order-form", OrderForm);
