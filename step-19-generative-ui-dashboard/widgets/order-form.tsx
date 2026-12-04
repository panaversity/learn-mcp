/**
 * OrderForm: the screen for `open_order_form`, and the one widget that writes.
 *
 * The form cannot talk to Postgres. When someone presses Save it calls the
 * server's `create_order` tool through the host (`app.callServerTool`), so the
 * write runs in the same place, with the same token, the same company lookup and
 * the same row-level security as a call the model made itself. Then it posts the
 * result back into the conversation.
 */
import { useState } from "react";
import type { FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { FormCard, Screen } from "./_cards";
import { WidgetStatus, companyOf, money, useWidget } from "./_shared";

type Customer = { customer_id: string; name: string; city: string; orders: number };
type Product = { product_id: string; product: string; category: string; list_price: number };
type Line = { product_id: string; quantity: number };

function OrderForm() {
  const state = useWidget("StockroomOrderForm");
  const customers = (state.payload?.customers ?? []) as Customer[];
  const products = (state.payload?.products ?? []) as Product[];
  const company = companyOf(state.payload);

  const [customerId, setCustomerId] = useState("");
  const [lines, setLines] = useState<Line[]>([{ product_id: "", quantity: 1 }]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{ text: string; error: boolean } | null>(null);

  const chosen = lines.filter((line) => line.product_id !== "");
  const priceOf = (productId: string) =>
    Number(products.find((product) => product.product_id === productId)?.list_price ?? 0);
  const estimate = chosen.reduce((sum, line) => sum + priceOf(line.product_id) * line.quantity, 0);
  const canSubmit = customerId !== "" && chosen.length > 0 && !busy;

  const updateLine = (index: number, patch: Partial<Line>) =>
    setLines((current) =>
      current.map((line, position) => (position === index ? { ...line, ...patch } : line)),
    );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!state.app || !canSubmit) return;

    setBusy(true);
    setSaved(null);
    try {
      const result = await state.app.callServerTool({
        name: "create_order",
        arguments: {
          customer_id: customerId,
          items: chosen.map((line) => ({ product_id: line.product_id, quantity: line.quantity })),
        },
      });

      const blocks = (result.content ?? []) as { type: string; text?: string }[];
      const text = blocks.find((block) => block.type === "text")?.text ?? "No message came back.";
      const failed = result.isError === true;
      setSaved({ text, error: failed });

      if (!failed) {
        // Tell the conversation what the person just did, so the model's next
        // answer knows about the order without anyone retyping it.
        await state.app.sendMessage({
          role: "user",
          content: [{ type: "text", text: `I placed this order from the form. ${text.split("\n")[0]}` }],
        });
        setLines([{ product_id: "", quantity: 1 }]);
      }
    } catch (error) {
      setSaved({
        text: `The order was not saved: ${error instanceof Error ? error.message : String(error)}`,
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title="New order" subtitle={company}>
      <WidgetStatus state={state}>
        <FormCard title="Customer and products">
          <form onSubmit={submit}>
          <label>
            Customer
            <select value={customerId} onChange={(event) => setCustomerId(event.target.value)}>
              <option value="">Choose a customer…</option>
              {customers.map((customer) => (
                <option key={customer.customer_id} value={customer.customer_id}>
                  {customer.name} — {customer.city}
                </option>
              ))}
            </select>
          </label>

          {lines.map((line, index) => (
            <div className="line" key={index}>
              <label>
                Product
                <select
                  value={line.product_id}
                  onChange={(event) => updateLine(index, { product_id: event.target.value })}
                >
                  <option value="">Choose a product…</option>
                  {products.map((product) => (
                    <option key={product.product_id} value={product.product_id}>
                      {product.product} — {money(product.list_price)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Quantity
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={line.quantity}
                  onChange={(event) =>
                    updateLine(index, { quantity: Math.max(1, Number(event.target.value) || 1) })
                  }
                />
              </label>
              <button
                type="button"
                className="secondary"
                onClick={() => setLines((current) => current.filter((_, position) => position !== index))}
                disabled={lines.length === 1}
                aria-label="Remove this line"
              >
                Remove
              </button>
            </div>
          ))}

          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => setLines((current) => [...current, { product_id: "", quantity: 1 }])}
            >
              Add product
            </button>
            <span className="note">Estimated total {money(estimate)} (prices come from the catalogue)</span>
          </div>

          {saved ? (
            <p className={saved.error ? "saved error" : "saved"} role={saved.error ? "alert" : "status"}>
              {saved.text}
            </p>
          ) : null}

          <div className="actions">
            <button type="submit" disabled={!canSubmit}>
              {busy ? "Saving…" : "Save order"}
            </button>
            {customerId === "" || chosen.length === 0 ? (
              <span className="note">Choose a customer and at least one product.</span>
            ) : null}
          </div>
          </form>
        </FormCard>
      </WidgetStatus>
    </Screen>
  );
}

createRoot(document.getElementById("root")!).render(<OrderForm />);
