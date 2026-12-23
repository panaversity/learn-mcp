// Orders table widget: renders list_orders (newest first, already paginated by the server).
// Read-only display; only the caller's company rows (server RLS); no org/user input; payload kept small.
import { mountWidget } from "./shared.js";

interface Order { order_id: string; customer_id: string; ordered_at: string; line_count: number; total_quantity: number; order_total: number; }

function OrdersTable({ data }: { data: any }) {
  const rows: Order[] = Array.isArray(data.orders) ? data.orders.slice(0, 50) : [];
  return (
    <>
      <table role="table" aria-label="Orders">
        <thead><tr><th>Order</th><th>Customer</th><th>When</th><th>Lines</th><th>Total</th></tr></thead>
        <tbody>
          {rows.map((o) => (
            <tr key={o.order_id}>
              <td>{o.order_id}</td><td>{o.customer_id}</td><td>{o.ordered_at}</td>
              <td>{o.line_count}</td><td>{o.order_total}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">{rows.length} order(s){data.next_cursor ? "; more available, ask for the next page" : ""}</p>
    </>
  );
}

await mountWidget("orders-table", OrdersTable);
