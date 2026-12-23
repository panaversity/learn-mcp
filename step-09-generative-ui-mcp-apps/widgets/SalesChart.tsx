// SalesChart widget (React). Fixed screen; model picks it. Renders get_sales_summary (month/product/customer). Only own data.
import { createRoot } from "react-dom/client";
import { createApp, toolResultData } from "./shared.js";

interface Group { key: string; label: string; revenue: number; orders: number; units: number; }

function SalesChart({ groups, groupBy }: { groups: Group[]; groupBy: string }) {
  const max = Math.max(1, ...groups.map((g) => g.revenue));
  return (
    <div role="img" aria-label={`Sales chart by ${groupBy}`}>
      {groups.map((g) => (
        <div className="bar-row" key={g.key}>
          <span>{g.label}</span>
          <div className="bar" style={{ width: `${(g.revenue / max * 100).toFixed(1)}%` }} />
          <span>{g.revenue}</span>
        </div>
      ))}
    </div>
  );
}

const app = createApp("sales-chart");
const root = createRoot(document.getElementById("root")!);
const render = (params: unknown) => {
  const d = toolResultData(params) as { groups?: Group[]; group_by?: string };
  root.render(<SalesChart groups={(d.groups ?? []).slice(0, 24)} groupBy={d.group_by ?? ""} />);
};
app.ontoolresult = render;
await app.connect();
