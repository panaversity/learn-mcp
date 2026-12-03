import { createRoot } from "react-dom/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";

// Rendered for list_orders (see src/index.ts's _meta.ui.resourceUri on
// that tool). The tool's own structuredContent shape, unchanged - this
// widget only ever displays what the signed-in company's own list_orders
// call already returned, never anything it fetches itself.
interface Order {
  orderId: string;
  orderDate: string;
  customerName: string;
  itemCount: number;
  orderTotal: string;
}

interface ListOrdersResult {
  orders: Order[];
  nextCursor: string | null;
}

function OrdersTable() {
  const [result, setResult] = useState<ListOrdersResult | null>(null);

  const { app, isConnected, error } = useApp({
    appInfo: { name: "OrdersTable", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (app) => {
      // structuredContent is the tool's own typed result object - read
      // that directly rather than re-parsing the human-readable text
      // content, which is a summary string, not JSON.
      app.ontoolresult = ({ structuredContent }) => {
        if (structuredContent) setResult(structuredContent as ListOrdersResult);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  if (error) return <div className="state">Couldn't connect: {error.message}</div>;
  if (!isConnected) return <div className="state">Connecting…</div>;
  if (!result) return <div className="state">Waiting for orders…</div>;
  if (result.orders.length === 0) return <div className="state">No orders match.</div>;

  return (
    <div>
      <table>
        <thead>
          <tr>
            <th>Order</th>
            <th>Date</th>
            <th>Customer</th>
            <th>Items</th>
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {result.orders.map((order) => (
            <tr key={order.orderId}>
              <td>{order.orderId}</td>
              <td>{order.orderDate}</td>
              <td>{order.customerName}</td>
              <td>{order.itemCount}</td>
              <td>{order.orderTotal}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.nextCursor && <div className="state">More orders exist - ask for the next page.</div>}
    </div>
  );
}

const styleTag = document.createElement("style");
styleTag.textContent = `
  html, body { margin: 0; background: transparent; color-scheme: light dark; font-family: system-ui, sans-serif; }
  #root { padding: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--color-border-default, #e3e6ea); }
  th { color: var(--color-text-secondary, #5a6270); font-weight: 600; }
  .state { padding: 12px; color: var(--color-text-secondary, #5a6270); font-size: 13px; }
`;
document.head.appendChild(styleTag);

createRoot(document.getElementById("root")!).render(<OrdersTable />);
