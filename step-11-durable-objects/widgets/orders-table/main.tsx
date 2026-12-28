import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import "./orders-table.css";
import { formatCount, formatMoney } from "../shared/format";
import { firstText, useStockroomApp } from "../shared/use-stockroom-app";

// The shape of list_orders' structuredContent (its outputSchema).
type Order = {
  order_number: string;
  order_date: string;
  customer: string;
  customer_email: string;
  lines: number;
  units: number;
  total: number;
};
type OrdersPage = { orders: Order[]; total_matching: number; next_cursor: string | null };

// Payload budget: list_orders returns at most 50 orders per page, and the
// table stops offering more pages after this many rows, so the iframe stays
// small and the user is pointed back to filters instead of endless scrolling.
const MAX_ROWS = 200;

function OrdersTable() {
  const { app, data, input, error } = useStockroomApp<OrdersPage>("Stockroom OrdersTable");
  const [orders, setOrders] = useState<Order[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  // A new tool result (the model called list_orders again) replaces the table.
  useEffect(() => {
    if (!data) return;
    setOrders(data.orders);
    setCursor(data.next_cursor);
    setMoreError(null);
  }, [data]);

  // Widget -> server: fetch the next page through the host with the SAME
  // filters the model used. The host sends it to our /mcp with the user's
  // own token, so the server re-checks the company exactly as for the model.
  async function loadMore() {
    if (!app || !cursor) return;
    setLoading(true);
    setMoreError(null);
    try {
      const filters = { ...(input ?? {}) };
      delete filters.cursor;
      const result = await app.callServerTool({ name: "list_orders", arguments: { ...filters, cursor } });
      if (result.isError) {
        setMoreError(firstText(result.content) ?? "Couldn't load more orders.");
        return;
      }
      const page = result.structuredContent as OrdersPage;
      setOrders((rows) => [...rows, ...page.orders]);
      setCursor(page.next_cursor);
    } catch {
      setMoreError("Couldn't reach the server. Try again in a moment.");
    } finally {
      setLoading(false);
    }
  }

  // Widget -> conversation: ask the model about one order, as if the user typed it.
  function askAbout(order: Order) {
    void app?.sendMessage({
      role: "user",
      content: [{ type: "text", text: `Tell me more about order ${order.order_number} for ${order.customer}.` }],
    });
  }

  if (error) return <p className="sr-card sr-error" role="alert">{error}</p>;
  if (!data) return <p className="sr-muted">Loading orders…</p>;
  if (orders.length === 0) return <p className="sr-card sr-muted">No orders match these filters.</p>;

  const canLoadMore = cursor !== null && orders.length < MAX_ROWS;
  return (
    <div className="sr-card orders">
      <div className="orders-scroll">
        <table>
          <caption>
            Showing {formatCount(orders.length)} of {formatCount(data.total_matching)} orders, newest first
          </caption>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col">Customer</th>
              <th scope="col" className="num">Lines</th>
              <th scope="col" className="num">Units</th>
              <th scope="col" className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.order_number}>
                <th scope="row">
                  <button type="button" className="link" onClick={() => askAbout(o)} title="Ask about this order">
                    {o.order_number}
                  </button>
                </th>
                <td>{o.order_date}</td>
                <td>
                  {o.customer}
                  <span className="sr-muted email">{o.customer_email}</span>
                </td>
                <td className="num">{formatCount(o.lines)}</td>
                <td className="num">{formatCount(o.units)}</td>
                <td className="num">{formatMoney(o.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {moreError && <p className="sr-error" role="alert">{moreError}</p>}
      {canLoadMore && (
        <button type="button" className="more" onClick={loadMore} disabled={loading}>
          {loading ? "Loading…" : "Load more orders"}
        </button>
      )}
      {cursor !== null && !canLoadMore && (
        <p className="sr-muted">More orders match. Ask with a date range, customer or product to narrow them down.</p>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
