// OrdersTable widget (React). Fixed screen; model picks it. Renders list_orders result.
// Only own-company data (server RLS); no org/user input; payload kept small. Accessible table. Text fallback server-side.
import { createRoot } from "react-dom/client";
import { createApp, toolResultData } from "./shared.js";

interface Order { order_id: string; customer_id: string; ordered_at: string; line_count: number; total_quantity: number; order_total: number; }

function OrdersTable({ orders }: { orders: Order[] }) {
  return (
    <>
      <table role="table" aria-label="Orders">
        <thead><tr><th>Order</th><th>Customer</th><th>When</th><th>Lines</th><th>Total</th></tr></thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.order_id}>
              <td>{o.order_id}</td><td>{o.customer_id}</td><td>{o.ordered_at}</td><td>{o.line_count}</td><td>{o.order_total}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">{orders.length} order(s)</p>
    </>
  );
}

const app = createApp("orders-table");
const root = createRoot(document.getElementById("root")!);
const render = (params: unknown) => {
  const data = toolResultData(params) as { orders?: Order[] };
  root.render(<OrdersTable orders={(data.orders ?? []).slice(0, 50)} />);
};
app.ontoolresult = render; // standard ext-apps; registered before connect()
await app.connect();
