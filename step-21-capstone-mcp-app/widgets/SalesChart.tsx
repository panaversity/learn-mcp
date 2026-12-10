// SalesChart widget. Fixed screen; model picks it. Renders get_sales_summary (month/product/customer). Only own data.
import { createApp, esc } from "./shared.js";
interface Group { key: string; label: string; revenue: number; orders: number; units: number; }
const app = createApp("sales-chart"); const root = document.getElementById("root")!;
app.ontoolresult = ({ content }: any) => render(extract(content)); await app.connect();
function extract(c: any): { groups?: Group[]; group_by?: string } { try { return JSON.parse(c?.[0]?.text ?? "{}"); } catch { return {}; } }
function render(d: { groups?: Group[]; group_by?: string }) {
  const g = (d.groups ?? []).slice(0, 24); const max = Math.max(1, ...g.map((x) => x.revenue));
  root.innerHTML = `<div role="img" aria-label="Sales chart by ${esc(d.group_by ?? "")}">${g.map((x) =>
    `<div class="bar-row"><span>${esc(x.label)}</span><div class="bar" style="width:${(x.revenue / max * 100).toFixed(1)}%"></div><span>${esc(x.revenue)}</span></div>`).join("")}</div>`;
}
