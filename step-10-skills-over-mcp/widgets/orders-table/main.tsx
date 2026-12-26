import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { useWidgetApp } from "../shared/app";
import "../shared/styles.css";

type OrderSummary = {
  orderId: string;
  orderedAt: string;
  customerName: string;
  lineCount: number;
  totalUnits: number;
  totalAmount: number;
};

type OrdersPage = {
  orders: OrderSummary[];
  hasMore: boolean;
  nextCursor: string | null;
};

function textOf(result: CallToolResult): string | null {
  const first = result.content?.find((item) => item.type === "text");
  return first && first.type === "text" ? first.text : null;
}

// The tool's structuredContent is the widget's data contract; the text content
// is only a fallback for hosts or older servers that do not send it.
function readOrders(result: CallToolResult): OrdersPage | null {
  const structured = result.structuredContent as Partial<OrdersPage> | undefined;
  if (!structured || !Array.isArray(structured.orders)) return null;
  return {
    orders: structured.orders,
    hasMore: Boolean(structured.hasMore),
    nextCursor: structured.nextCursor ?? null
  };
}

function formatAmount(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

function OrdersTable() {
  const [page, setPage] = useState<OrdersPage | null>(null);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const { app, isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The orders tool could not run.");
      return;
    }
    const next = readOrders(result);
    if (!next) {
      setFallback(textOf(result) ?? "No orders data in this result.");
      return;
    }
    setOrders(next.orders);
    setPage(next);
    setFallback(null);
    setToolError(null);
  });

  async function loadMore() {
    if (!app || !page?.nextCursor) return;
    setLoadingMore(true);
    setToolError(null);
    try {
      // The host runs this call as the signed-in user, so the server checks it
      // like any other tool call, and the widget never sees a token.
      const result = await app.callServerTool({
        name: "list_orders",
        arguments: { cursor: page.nextCursor }
      });
      if (result.isError) {
        setToolError(textOf(result) ?? "The orders tool could not load the next page.");
        return;
      }
      const next = readOrders(result);
      if (!next) {
        setToolError("The orders tool returned an unexpected response.");
        return;
      }
      setOrders((current) => [...current, ...next.orders]);
      setPage(next);
    } catch {
      setToolError("Could not load the next page.");
    } finally {
      setLoadingMore(false);
    }
  }

  if (error) return <p className="notice notice-error">Could not connect to the host: {error.message}</p>;
  if (!isConnected) return <p className="notice">Connecting to the host...</p>;
  if (fallback) return <pre className="fallback">{fallback}</pre>;
  if (!page) return <p className="notice">Waiting for orders...</p>;

  return (
    <section className="widget" aria-label="Sales orders">
      <header className="widget-header">
        <h1>Orders</h1>
        <p className="muted">{orders.length} shown</p>
      </header>
      {toolError ? (
        <p className="notice notice-error" role="alert">
          {toolError}
        </p>
      ) : null}
      <table>
        <caption>Orders for the signed-in company</caption>
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Date</th>
            <th scope="col">Customer</th>
            <th scope="col" className="numeric">
              Lines
            </th>
            <th scope="col" className="numeric">
              Units
            </th>
            <th scope="col" className="numeric">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {orders.length === 0 ? (
            <tr>
              <td colSpan={6} className="muted">
                No orders match these filters.
              </td>
            </tr>
          ) : (
            orders.map((order) => (
              <tr key={order.orderId}>
                <td>
                  <code>{order.orderId}</code>
                </td>
                <td>{order.orderedAt.slice(0, 10)}</td>
                <td>{order.customerName}</td>
                <td className="numeric">{order.lineCount}</td>
                <td className="numeric">{order.totalUnits}</td>
                <td className="numeric">{formatAmount(order.totalAmount)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <footer className="widget-footer">
        {page.hasMore ? (
          <button type="button" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? "Loading..." : "Load more orders"}
          </button>
        ) : (
          <span className="muted">End of results</span>
        )}
      </footer>
    </section>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<OrdersTable />);
