/**
 * One purchase order, as a document a person can act on.
 *
 * The buttons call the same tools the model calls, through the host, so a click
 * runs with the person's own token and company. Nothing is trusted from the
 * widget: the server re-checks the role and the order's current status, which is
 * why the card can show "approve" and still be refused for a member.
 */
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Screen } from "./_cards";
import { WidgetStatus, companyOf, count, money, useWidget } from "./_shared";

type Line = { sku: string; name: string; quantity: number; unit_cost: number; line_total: number };

type PurchaseOrder = {
  reference: string;
  status: string;
  supplier: string;
  note: string;
  total: number;
  created_by: string;
  approved_by: string | null;
  created_at: string | null;
  approved_at: string | null;
  received_at: string | null;
  lines: Line[];
};

const STEPS = ["pending_approval", "approved", "sent", "received"] as const;

const STEP_LABEL: Record<string, string> = {
  pending_approval: "Pending approval",
  approved: "Approved",
  sent: "Sent to supplier",
  received: "Received",
  draft: "Draft",
  cancelled: "Cancelled",
};

function PurchaseOrderCard() {
  const state = useWidget("StockroomPurchaseOrder");
  const initial = state.payload?.purchase_order as PurchaseOrder | undefined;
  const company = companyOf(state.payload);
  const [order, setOrder] = useState<PurchaseOrder | undefined>(initial);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  // A later tool result (an approval, a delivery) replaces the card's copy.
  useEffect(() => {
    if (initial && initial.reference !== order?.reference) setOrder(initial);
  }, [initial, order?.reference]);

  async function run(tool: "approve_purchase_order" | "receive_purchase_order") {
    if (!state.app || !order) return;
    setBusy(tool);
    setMessage(null);
    try {
      const result = (await state.app.callServerTool({
        name: tool,
        arguments: { reference: order.reference },
      })) as {
        isError?: boolean;
        content?: { type: string; text?: string }[];
        structuredContent?: { purchase_order?: PurchaseOrder };
      };

      const text = result.content?.find((block) => block.type === "text")?.text;

      if (result.isError) {
        setMessage({ tone: "error", text: text || "The server refused that change." });
      } else {
        if (result.structuredContent?.purchase_order) setOrder(result.structuredContent.purchase_order);
        setMessage({ tone: "ok", text: text || "Saved." });
      }
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy("");
    }
  }

  const stepIndex = order ? STEPS.indexOf(order.status as (typeof STEPS)[number]) : -1;

  return (
    <Screen title="Purchase order" subtitle={company}>
      <WidgetStatus state={state}>
        {order ? (
          <>
            <div className="po-head">
              <div>
                <div className="po-ref mono">{order.reference}</div>
                <div className="po-supplier">{order.supplier}</div>
              </div>
            </div>

            <ol className="timeline">
              {STEPS.map((step, index) => (
                <li
                  key={step}
                  className={index < stepIndex ? "done" : index === stepIndex ? "current" : "todo"}
                >
                  {STEP_LABEL[step]}
                </li>
              ))}
            </ol>

            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th className="num">Qty</th>
                    <th className="num">Line total</th>
                  </tr>
                </thead>
                <tbody>
                  {order.lines.map((line) => (
                    <tr key={line.sku} className="reveal-row">
                      <td className="cell-main">
                        {line.name}
                        <span className="sub mono">
                          {line.sku} · {money(line.unit_cost)} each
                        </span>
                      </td>
                      <td className="num">{count(line.quantity)}</td>
                      <td className="num">{money(line.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="total">
              <span>Total at cost</span>
              <span>{money(order.total)}</span>
            </div>

            {order.note ? <p className="note">Note: {order.note}</p> : null}

            <div className="actions">
              {order.status === "pending_approval" ? (
                <button onClick={() => void run("approve_purchase_order")} disabled={busy !== ""}>
                  {busy === "approve_purchase_order" ? "Approving…" : "Approve order"}
                </button>
              ) : null}
              {order.status === "approved" || order.status === "sent" ? (
                <button onClick={() => void run("receive_purchase_order")} disabled={busy !== ""}>
                  {busy === "receive_purchase_order" ? "Recording…" : "Mark as received"}
                </button>
              ) : null}
              <span className="note">
                {order.approved_by ? `Approved by ${order.approved_by}. ` : ""}
                {order.received_at ? "Stock movements were written when this order was received." : ""}
              </span>
            </div>

            {message ? <p className={message.tone === "error" ? "saved error" : "saved"}>{message.text}</p> : null}
          </>
        ) : (
          <p className="note">The server did not send an order to draw.</p>
        )}
      </WidgetStatus>
    </Screen>
  );
}

createRoot(document.getElementById("root")!).render(<PurchaseOrderCard />);
