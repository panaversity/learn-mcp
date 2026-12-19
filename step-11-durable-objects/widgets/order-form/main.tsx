import { useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { useWidgetApp } from "../shared/app";
import "../shared/styles.css";
import "./form.css";

type CustomerOption = { customerId: string; name: string };
type ProductOption = { productId: string; name: string; currentPrice: number };
type FormOptions = { customers: CustomerOption[]; products: ProductOption[]; truncated: boolean };

type Line = { productId: string; quantity: number };

type CreatedOrder = {
  orderId: string;
  orderedAt: string;
  customerName: string;
  lineCount: number;
  totalUnits: number;
  totalAmount: number;
};

function textOf(result: CallToolResult): string | null {
  const first = result.content?.find((item) => item.type === "text");
  return first && first.type === "text" ? first.text : null;
}

function readOptions(result: CallToolResult): FormOptions | null {
  const structured = result.structuredContent as Partial<FormOptions> | undefined;
  if (!structured || !Array.isArray(structured.customers) || !Array.isArray(structured.products)) {
    return null;
  }
  return {
    customers: structured.customers,
    products: structured.products,
    truncated: Boolean(structured.truncated)
  };
}

function formatAmount(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

function OrderForm() {
  const [options, setOptions] = useState<FormOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState("");
  const [lines, setLines] = useState<Line[]>([{ productId: "", quantity: 1 }]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedOrder | null>(null);

  const { app, isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setOptionsError(textOf(result) ?? "Could not load customers and products.");
      return;
    }
    const parsed = readOptions(result);
    // create_order results come back through the awaited call below, not here.
    if (parsed) {
      setOptions(parsed);
      setOptionsError(null);
    }
  });

  function updateLine(index: number, patch: Partial<Line>) {
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  function removeLine(index: number) {
    setLines((current) => current.filter((_, i) => i !== index));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!app) return;
    const items = lines.filter((line) => line.productId && line.quantity > 0);
    if (!customerId || items.length === 0) {
      setSubmitError("Choose a customer and at least one product.");
      return;
    }
    const seen = new Set<string>();
    for (const item of items) {
      if (seen.has(item.productId)) {
        setSubmitError("Each product can appear only once. Combine the quantities.");
        return;
      }
      seen.add(item.productId);
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      // The host runs this as the signed-in user, so create_order's tenant,
      // role and validation checks apply exactly as they do to the model.
      const result = await app.callServerTool({
        name: "create_order",
        arguments: { customerId, items }
      });
      if (result.isError) {
        setSubmitError(textOf(result) ?? "The order was not created.");
        return;
      }
      const order = result.structuredContent as CreatedOrder | undefined;
      if (!order?.orderId) {
        setSubmitError("The order tool returned an unexpected response.");
        return;
      }
      setCreated(order);
      setLines([{ productId: "", quantity: 1 }]);
      void app
        .sendMessage({
          role: "user",
          content: [{ type: "text", text: `Created order ${order.orderId} for ${order.customerName} with the order form.` }]
        })
        .catch(() => undefined);
    } catch {
      setSubmitError("Could not create the order.");
    } finally {
      setSubmitting(false);
    }
  }

  if (error) return <p className="notice notice-error">Could not connect to the host: {error.message}</p>;
  if (!isConnected) return <p className="notice">Connecting to the host...</p>;
  if (optionsError) return <p className="notice notice-error" role="alert">{optionsError}</p>;
  if (!options) return <p className="notice">Loading customers and products...</p>;

  if (created) {
    return (
      <section className="widget" aria-label="Order created">
        <header className="widget-header">
          <h1>Order created</h1>
          <p className="muted">{created.orderedAt}</p>
        </header>
        <p className="created-summary">
          <strong>{created.orderId}</strong> for {created.customerName}
        </p>
        <p className="muted">
          {created.lineCount} line(s), {created.totalUnits} unit(s), total {formatAmount(created.totalAmount)}
        </p>
        <button type="button" onClick={() => setCreated(null)}>
          Create another order
        </button>
      </section>
    );
  }

  return (
    <section className="widget" aria-label="New sales order">
      <header className="widget-header">
        <h1>New order</h1>
        <p className="muted">Prices come from the catalog when the order is created.</p>
      </header>
      <form onSubmit={submit}>
        <label className="field">
          <span>Customer</span>
          <select value={customerId} onChange={(event) => setCustomerId(event.target.value)} required>
            <option value="">Choose a customer</option>
            {options.customers.map((customer) => (
              <option key={customer.customerId} value={customer.customerId}>
                {customer.name}
              </option>
            ))}
          </select>
        </label>

        <fieldset>
          <legend>Products</legend>
          {lines.map((line, index) => (
            <div className="line" key={index}>
              <label className="field">
                <span>Product</span>
                <select
                  value={line.productId}
                  onChange={(event) => updateLine(index, { productId: event.target.value })}
                >
                  <option value="">Choose a product</option>
                  {options.products.map((product) => (
                    <option key={product.productId} value={product.productId}>
                      {product.name} ({formatAmount(product.currentPrice)})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field quantity">
                <span>Quantity</span>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={line.quantity}
                  onChange={(event) => updateLine(index, { quantity: Number(event.target.value) })}
                />
              </label>
              <button
                type="button"
                className="secondary"
                onClick={() => removeLine(index)}
                disabled={lines.length === 1}
                aria-label={`Remove product line ${index + 1}`}
              >
                Remove
              </button>
            </div>
          ))}
          <button type="button" className="secondary" onClick={() => setLines((current) => [...current, { productId: "", quantity: 1 }])}>
            Add product
          </button>
        </fieldset>

        {submitError ? (
          <p className="notice notice-error" role="alert">
            {submitError}
          </p>
        ) : null}

        <button type="submit" disabled={submitting}>
          {submitting ? "Creating..." : "Create order"}
        </button>
      </form>
      {options.truncated ? (
        <p className="muted">Some customers or products are not listed. Use the chat to narrow the request.</p>
      ) : null}
    </section>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<OrderForm />);
