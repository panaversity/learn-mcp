// OrdersTable widget. Fixed screen; model picks it. Renders list_orders result. Read-only display + text fallback server-side.
// Only own-company data (server RLS); no org/user input; payload kept small. Accessible table.
import { createApp, esc } from "./shared.js";

interface Order { order_id: string; customer_id: string; ordered_at: string; line_count: number; total_quantity: number; order_total: number; }

const app = createApp("orders-table");
const root = document.getElementById("root")!;
app.ontoolresult = ({ content }: any) => { render(extract(content)); };
await app.connect();
function extract(content: any): { orders: Order[] } { try { return JSON.parse(content?.[0]?.text ?? content?.structuredContent ?? "{}"); } catch { return { orders: [] }; } }
function render(data: { orders?: Order[] }) {
  const rows = (data.orders ?? []).slice(0, 50);
  root.innerHTML = `<table role="table" aria-label="Orders"><thead><tr><th>Order</th><th>Customer</th><th>When</th><th>Lines</th><th>Total</th></tr></thead><tbody>${
    rows.map((o) => `<tr><td>${esc(o.order_id)}</td><td>${esc(o.customer_id)}</td><td>${esc(o.ordered_at)}</td><td>${esc(o.line_count)}</td><td>${esc(o.order_total)}</td></tr>`).join("")
  }</tbody></table><p class="muted">${rows.length} order(s)</p>`;
}
