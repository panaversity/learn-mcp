import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useWidgetApp } from "../shared/app";
import { Fallback, MetricList, Notice, TargetBar, WidgetFrame } from "../shared/components";
import type { WidgetMetric, WidgetTarget } from "../shared/contract";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type Totals = { orderCount?: number; unitsSold?: number; totalRevenue?: number };

type KpiView = {
  period: string;
  currency: string | null;
  metrics: WidgetMetric[];
  target: WidgetTarget | null;
};

/**
 * The KPI card: a period's headline numbers, the change against the previous
 * period, and progress against the company's sales target. It reads
 * get_sales_kpis; other tools that return the same totals can reuse it.
 */
function readKpis(raw: Record<string, unknown>): KpiView | null {
  const totals = raw.totals as Totals | undefined;
  if (!totals || typeof totals !== "object") return null;

  const previous = (raw.previous ?? null) as Totals | null;
  const deltas = (raw.deltas ?? null) as { revenue?: number | null; orders?: number | null; units?: number | null } | null;
  const metrics: WidgetMetric[] = [
    {
      label: "Revenue",
      value: Number(totals.totalRevenue ?? 0),
      delta: deltas?.revenue ?? null,
      hint: previous ? `was ${Number(previous.totalRevenue ?? 0)}` : null
    },
    {
      label: "Orders",
      value: Number(totals.orderCount ?? 0),
      delta: deltas?.orders ?? null,
      hint: previous ? `was ${Number(previous.orderCount ?? 0)}` : null
    },
    {
      label: "Units",
      value: Number(totals.unitsSold ?? 0),
      delta: deltas?.units ?? null,
      hint: previous ? `was ${Number(previous.unitsSold ?? 0)}` : null
    }
  ];

  const rawTarget = raw.target as { periodTarget?: number; percent?: number } | null | undefined;
  const target = rawTarget && typeof rawTarget.periodTarget === "number" && rawTarget.periodTarget > 0
    ? {
        label: "Sales target",
        current: Number(totals.totalRevenue ?? 0),
        target: rawTarget.periodTarget,
        percent: Number(rawTarget.percent ?? 0)
      }
    : null;

  return {
    period: String((raw.period as { label?: string } | undefined)?.label ?? ""),
    currency: typeof raw.currency === "string" ? raw.currency : null,
    metrics,
    target
  };
}

function KpiCard() {
  const [view, setView] = useState<KpiView | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The KPIs tool could not run.");
      return;
    }
    const next = readStructured(result, readKpis);
    if (!next) {
      setFallback(textOf(result) ?? "No KPI data in this result.");
      return;
    }
    setView(next);
    setFallback(null);
    setToolError(null);
  });

  if (error) return <Notice tone="error">Could not connect to the host: {error.message}</Notice>;
  if (!isConnected) return <Notice>Connecting to the host...</Notice>;
  if (fallback) return <Fallback text={fallback} />;
  if (toolError) return <Notice tone="error" role="alert">{toolError}</Notice>;
  if (!view) return <Notice>Waiting for the KPIs...</Notice>;

  return (
    <WidgetFrame title="Sales KPIs" subtitle={view.period || undefined} label="Sales KPIs">
      <MetricList metrics={view.metrics} currency={view.currency} />
      {view.target ? <TargetBar target={view.target} currency={view.currency} /> : null}
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<KpiCard />);
