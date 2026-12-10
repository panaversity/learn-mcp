// KPI card widget: compact totals from get_dashboard_kpis (or any sales-summary result).
// The server scopes every number to the caller's company; the widget only displays what it received.
import { groupsFrom, mountWidget } from "./shared.js";

function KpiCard({ data }: { data: any }) {
  const groups = groupsFrom(data);
  const revenue = groups.reduce((n: number, g: any) => n + Number(g.revenue ?? 0), 0);
  const orders = groups.reduce((n: number, g: any) => n + Number(g.orders ?? 0), 0);
  return (
    <section className="kpis" aria-label="Sales key performance indicators">
      <article><h2>Revenue</h2><strong>{revenue.toFixed(2)}</strong></article>
      <article><h2>Orders</h2><strong>{orders}</strong></article>
      <article><h2>Groups</h2><strong>{groups.length}</strong></article>
      <article><h2>View</h2><strong>{data.group_by ?? "Sales"}</strong></article>
    </section>
  );
}

await mountWidget("kpi-card", KpiCard);
