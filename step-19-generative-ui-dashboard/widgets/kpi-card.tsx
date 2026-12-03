import { createRoot } from "react-dom/client";
import { useWidgetData } from "./lib/useWidgetData";
import { StateMessage, Card } from "./lib/components";
import { injectStyle } from "./lib/theme";

// A compact grid of labeled numeric stats - "at a glance" answers like
// "how are we doing" that don't need a table or a chart. Not yet wired
// to a tool (see DASHBOARD.md): get_dashboard_overview, added in a
// later prompt, will be the first consumer.
interface Stat {
  label: string;
  value: string;
  hint?: string;
}

interface KpiCardResult {
  stats: Stat[];
}

function KpiCard() {
  const { status, error, data } = useWidgetData<KpiCardResult>("KpiCard");

  if (status !== "ready") return <StateMessage status={status} error={error} waitingText="Waiting for figures…" />;
  if (data!.stats.length === 0) return <div className="state">No figures yet.</div>;

  return (
    <div className="kpi-grid">
      {data!.stats.map((stat) => (
        <Card key={stat.label}>
          <div className="kpi-value">{stat.value}</div>
          <div className="kpi-label">{stat.label}</div>
          {stat.hint && <div className="kpi-hint">{stat.hint}</div>}
        </Card>
      ))}
    </div>
  );
}

injectStyle(`
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 8px; }
  .widget-card { border: 1px solid var(--color-border-default, #e3e6ea); border-radius: 8px; padding: 10px 12px; }
  .kpi-value { font-size: 20px; font-weight: 600; color: var(--color-text-primary, #0f1111); }
  .kpi-label { color: var(--color-text-secondary, #5a6270); margin-top: 2px; }
  .kpi-hint { color: var(--color-text-secondary, #5a6270); font-size: 11px; margin-top: 4px; }
`);

createRoot(document.getElementById("root")!).render(<KpiCard />);
