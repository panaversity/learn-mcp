import { StrictMode, useEffect, useMemo, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "./order-form.css";
import { formatMoney } from "../shared/format";
import { firstText, useStockroomApp } from "../shared/use-stockroom-app";

// open_order_form's structuredContent (its outputSchema).
type Choices = {
  customers: { name: string; email: string; city: string | null }[];
  products: { name: string; category: string; list_price: number }[];
  more_customers: boolean;
  more_products: boolean;
  prefill: { customer: string | null; items: { product: string; quantity: number }[] };
};
// create_order's structuredContent.
type CreatedOrder = {
  order_number: string;
  order_date: string;
  customer: string;
  customer_email: string;
  items: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
};
type Line = { id: number; product: string; quantity: number };

let nextLineId = 1;
const newLine = (product = "", quantity = 1): Line => ({ id: nextLineId++, product, quantity });

function OrderForm() {
  const { app, data, error } = useStockroomApp<Choices>("Stockroom OrderForm");
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedOrder | null>(null);

  // Start from whatever the model pre-filled from the conversation.
  useEffect(() => {
    if (!data) return;
    setCustomer(data.prefill.customer ?? "");
    setLines(data.prefill.items.length ? data.prefill.items.map((i) => newLine(i.product, i.quantity)) : [newLine()]);
    setCreated(null);
    setProblem(null);
  }, [data]);

  const prices = useMemo(() => new Map(data?.products.map((p) => [p.name, p.list_price]) ?? []), [data]);
  const filled = lines.filter((l) => l.product);
  const estimate = filled.reduce((sum, l) => sum + (prices.get(l.product) ?? 0) * l.quantity, 0);
  const duplicate = new Set(filled.map((l) => l.product)).size !== filled.length;
  const ready = customer !== "" && filled.length > 0 && !duplicate && filled.every((l) => l.quantity >= 1);

  const update = (id: number, change: Partial<Line>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...change } : l)));

  // Widget -> server: the user pressed "Create order", which is their
  // confirmation. The host forwards the call to our /mcp with the user's own
  // token, so create_order checks the company and role exactly as when the
  // model calls it, and row-level security refuses any other company's rows.
  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!app || !ready || submitting) return;
    setSubmitting(true);
    setProblem(null);
    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: { customer, items: filled.map((l) => ({ product: l.product, quantity: l.quantity })) },
      });
      if (result.isError) {
        setProblem(firstText(result.content) ?? "The order wasn't created.");
        return;
      }
      const order = result.structuredContent as CreatedOrder;
      setCreated(order);
      // Tell the model quietly, so it knows the order exists and doesn't create it again.
      await app
        .updateModelContext({
          content: [{ type: "text", text: `The user created order ${order.order_number} for ${order.customer} (${formatMoney(order.total)}) in the order form.` }],
        })
        .catch(() => {}); // Optional: a host may not support it.
    } catch {
      // We can't tell whether the order was saved, so don't invite a blind retry.
      setProblem("Couldn't reach the server, so the order may or may not have been saved. Ask to list today's orders before trying again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (error) return <p className="sr-card sr-error" role="alert">{error}</p>;
  if (!data) return <p className="sr-muted">Loading the order form…</p>;

  if (created) {
    return (
      <div className="sr-card form" role="status">
        <p className="done">
          Order <strong>{created.order_number}</strong> created for {created.customer} on {created.order_date}.
        </p>
        <ul className="summary">
          {created.items.map((i) => (
            <li key={i.product}>
              {i.quantity} × {i.product} at {formatMoney(i.unit_price)} = {formatMoney(i.line_total)}
            </li>
          ))}
        </ul>
        <p className="total">Total {formatMoney(created.total)}</p>
        <button type="button" className="secondary" onClick={() => { setCreated(null); setLines([newLine()]); }}>
          Enter another order
        </button>
      </div>
    );
  }

  return (
    <form className="sr-card form" onSubmit={submit} aria-label="New order">
      <label className="field">
        <span>Customer</span>
        <select value={customer} onChange={(e) => setCustomer(e.target.value)} required>
          <option value="">Choose a customer…</option>
          {data.customers.map((c) => (
            <option key={c.email} value={c.email}>
              {c.name}{c.city ? ` (${c.city})` : ""} · {c.email}
            </option>
          ))}
        </select>
      </label>

      <fieldset>
        <legend>Products</legend>
        {lines.map((l, index) => (
          <div className="line" key={l.id}>
            <select aria-label={`Product ${index + 1}`} value={l.product} onChange={(e) => update(l.id, { product: e.target.value })}>
              <option value="">Choose a product…</option>
              {data.products.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} · {formatMoney(p.list_price)}
                </option>
              ))}
            </select>
            <input
              aria-label={`Quantity ${index + 1}`}
              type="number"
              min={1}
              max={10000}
              value={l.quantity}
              onChange={(e) => update(l.id, { quantity: Math.max(1, Math.min(10_000, Math.trunc(Number(e.target.value) || 1))) })}
            />
            <button
              type="button"
              className="icon"
              aria-label={`Remove product ${index + 1}`}
              disabled={lines.length === 1}
              onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))}
            >
              ×
            </button>
          </div>
        ))}
        <button type="button" className="secondary" disabled={lines.length >= 50} onClick={() => setLines((ls) => [...ls, newLine()])}>
          Add product
        </button>
      </fieldset>

      {duplicate && <p className="sr-error">Each product can appear only once. Add the quantities together instead.</p>}
      {(data.more_customers || data.more_products) && (
        <p className="sr-muted small">Only the first 200 customers and products are listed. Ask in the chat for one that isn't here.</p>
      )}
      {problem && <p className="sr-error" role="alert">{problem}</p>}

      <div className="actions">
        <span className="estimate">
          Estimated total <strong>{formatMoney(estimate)}</strong>
          <span className="sr-muted small"> at today's list prices</span>
        </span>
        {/* A plain button, not type="submit": a host may sandbox the iframe
            without "allow-forms", and then a form submit never fires at all. */}
        <button type="button" className="primary" disabled={!ready || submitting} onClick={() => void submit()}>
          {submitting ? "Creating…" : "Create order"}
        </button>
      </div>
    </form>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
