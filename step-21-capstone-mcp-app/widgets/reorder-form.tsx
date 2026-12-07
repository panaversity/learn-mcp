/**
 * The reorder form: a person picks the supplier, edits the suggested quantities
 * and presses Save. The widget then calls `create_purchase_order` through the
 * host, so the write runs with that person's token and company, and the server's
 * checks (role, supplier, SKUs, prices) all still apply.
 *
 * The suggested quantity is the product's own rule (target minus on hand),
 * computed on the server. The form starts from it and never recomputes prices:
 * the server prices the order from the catalogue when it saves.
 */
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Screen } from "./_cards";
import { WidgetStatus, companyOf, count, money, useWidget } from "./_shared";

type Item = {
  sku: string;
  name: string;
  supplier: string;
  supplier_id: string;
  on_hand: number;
  reorder_point: number;
  target_stock: number;
  suggested: number;
  unit_cost: number;
};

type Supplier = { supplier_id: string; name: string };

function ReorderForm() {
  const state = useWidget("StockroomReorderForm");
  const items = (state.payload?.items ?? []) as Item[];
  const suppliers = (state.payload?.suppliers ?? []) as Supplier[];
  const company = companyOf(state.payload);

  const firstSupplier = items[0]?.supplier_id ?? suppliers[0]?.supplier_id ?? "";
  const [supplierId, setSupplierId] = useState(firstSupplier);
  const [quantities, setQuantities] = useState<Record<string, number>>(() =>
    Object.fromEntries(items.map((item) => [item.sku, item.supplier_id === firstSupplier ? item.suggested : 0])),
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  // The payload arrives after the first render, so pick the supplier once it is here.
  useEffect(() => {
    if (items.length === 0 && suppliers.length === 0) return;
    if (suppliers.some((s) => s.supplier_id === supplierId)) return;
    const first = items[0]?.supplier_id ?? suppliers[0]?.supplier_id ?? "";
    if (first === supplierId) return;
    setSupplierId(first);
    setQuantities(Object.fromEntries(items.map((item) => [item.sku, item.supplier_id === first ? item.suggested : 0])));
  }, [items, suppliers, supplierId]);

  // Only this supplier's products are ordered together: one order is one document.
  const rows = useMemo(
    () => items.filter((item) => item.supplier_id === supplierId),
    [items, supplierId],
  );

  const chosen = rows.filter((item) => (quantities[item.sku] ?? 0) > 0);
  const total = chosen.reduce((sum, item) => sum + (quantities[item.sku] ?? 0) * item.unit_cost, 0);

  function chooseSupplier(id: string) {
    setSupplierId(id);
    setMessage(null);
    setQuantities((current) => {
      const next = { ...current };
      for (const item of items) {
        if (item.supplier_id === id && !(next[item.sku] && next[item.sku]! > 0)) next[item.sku] = item.suggested;
      }
      return next;
    });
  }

  async function submit() {
    if (!state.app) return;
    if (chosen.length === 0) {
      setMessage({ tone: "error", text: "Choose at least one product with a quantity above zero." });
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      const result = (await state.app.callServerTool({
        name: "create_purchase_order",
        arguments: {
          supplier_id: supplierId,
          note: note.trim(),
          lines: chosen.map((item) => ({ sku: item.sku, quantity: quantities[item.sku] })),
        },
      })) as {
        isError?: boolean;
        content?: { type: string; text?: string }[];
        structuredContent?: { purchase_order?: { reference: string; total: number } };
      };

      const text = result.content?.find((block) => block.type === "text")?.text;
      if (result.isError) {
        setMessage({ tone: "error", text: text || "The server refused the order." });
      } else {
        const reference = result.structuredContent?.purchase_order?.reference;
        setMessage({
          tone: "ok",
          text: reference
            ? `Saved ${reference} for ${money(result.structuredContent?.purchase_order?.total ?? total)}. It is waiting for a manager to approve it.`
            : text || "Purchase order saved.",
        });
        setQuantities(Object.fromEntries(items.map((item) => [item.sku, 0])));
        setNote("");
      }
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title="Create a purchase order" subtitle={company}>
      <WidgetStatus state={state}>
        {items.length === 0 ? (
          <p className="note">Nothing is below its reorder point, so there is nothing to order.</p>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label>
              Supplier
              <select value={supplierId} onChange={(event) => chooseSupplier(event.target.value)}>
                {suppliers.map((supplier) => (
                  <option key={supplier.supplier_id} value={supplier.supplier_id}>
                    {supplier.name}
                  </option>
                ))}
              </select>
            </label>

            {/* A list of rows, not a six-column table: in a chat panel the
                product needs the width, and the quantity and line total sit
                together on the right. */}
            <div className="list">
              {rows.length === 0 ? (
                <div className="list-row">This supplier has nothing below its reorder point.</div>
              ) : (
                rows.map((item) => {
                  const quantity = quantities[item.sku] ?? 0;
                  return (
                    <div className="list-row" key={item.sku}>
                      <div>
                        <span className="row-title">{item.name}</span>
                        <span className="sub mono">
                          {item.sku} · {count(item.on_hand)} on hand, target {count(item.target_stock)} ·{" "}
                          {money(item.unit_cost)} each
                        </span>
                      </div>
                      <div className="row-end">
                        <input
                          className="qty"
                          type="number"
                          min={0}
                          max={100000}
                          value={quantity}
                          aria-label={`Quantity for ${item.name}`}
                          onChange={(event) =>
                            setQuantities((current) => ({
                              ...current,
                              [item.sku]: Math.max(0, Math.min(100000, Number(event.target.value) || 0)),
                            }))
                          }
                        />
                        <span className="row-value">{money(quantity * item.unit_cost)}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <label>
              Note for the supplier (optional)
              <input
                value={note}
                maxLength={500}
                placeholder="Deliver to the back door before noon"
                onChange={(event) => setNote(event.target.value)}
              />
            </label>

            <div className="total">
              <span>
                {chosen.length} line{chosen.length === 1 ? "" : "s"} · total at cost
              </span>
              <span>{money(total)}</span>
            </div>

            <div className="actions">
              <button type="submit" disabled={busy || chosen.length === 0}>
                {busy ? "Saving…" : "Save purchase order"}
              </button>
              <span className="note">Saved as pending approval; a manager approves it before it is sent.</span>
            </div>

            {message ? <p className={message.tone === "error" ? "saved error" : "saved"}>{message.text}</p> : null}
          </form>
        )}
      </WidgetStatus>
    </Screen>
  );
}

createRoot(document.getElementById("root")!).render(<ReorderForm />);
