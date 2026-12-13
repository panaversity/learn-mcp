// Sales chart widget: horizontal bars from get_sales_summary (month/product/customer)
// or from a fixed-question result (rows[]). Only the caller's company data; no org/user input.
import { groupsFrom, mountWidget } from "./shared.js";

function SalesChart({ data }: { data: any }) {
  const groups = groupsFrom(data).slice(0, 24);
  const max = Math.max(1, ...groups.map((g: any) => Number(g.revenue ?? 0)));
  return (
    <div role="img" aria-label={`Sales chart by ${data.group_by ?? "group"}`}>
      {groups.map((g: any) => (
        <div className="bar-row" key={`${g.key}-${g.label}`}>
          <span>{g.label}</span>
          <div className="bar" style={{ width: `${(Number(g.revenue ?? 0) / max) * 100}%` }} />
          <span>{g.revenue}</span>
        </div>
      ))}
      {groups.length === 0 ? <p className="muted">No sales for this period.</p> : null}
    </div>
  );
}

await mountWidget("sales-chart", SalesChart);
