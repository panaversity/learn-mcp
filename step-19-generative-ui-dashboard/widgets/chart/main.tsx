import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useWidgetApp } from "../shared/app";
import { BarList, Fallback, MetricList, Notice, WidgetFrame } from "../shared/components";
import type { WidgetMetric, WidgetRow } from "../shared/contract";
import { labelOf, valueOf } from "../shared/format";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type ChartView = {
  title: string;
  subtitle: string | null;
  metrics: WidgetMetric[] | null;
  items: { label: string; value: number }[];
  truncated: boolean;
};

/**
 * One chart for every tool that returns grouped numbers: get_sales_summary
 * (with its totals) and answer_business_question (plain rows). It picks the
 * label and the measure from each row, so new group-by fields need no change.
 */
function readChart(raw: Record<string, unknown>): ChartView | null {
  if (Array.isArray(raw.rows) && raw.totals && typeof raw.totals === "object") {
    const totals = raw.totals as { orderCount?: number; unitsSold?: number; totalRevenue?: number };
    return {
      title: `Sales by ${String(raw.groupBy ?? "summary")}`,
      subtitle: String(raw.period ?? ""),
      metrics: [
        { label: "Revenue", value: Number(totals.totalRevenue ?? 0) },
        { label: "Orders", value: Number(totals.orderCount ?? 0) },
        { label: "Units", value: Number(totals.unitsSold ?? 0) }
      ],
      items: (raw.rows as WidgetRow[]).map((row) => ({ label: labelOf(row), value: valueOf(row) })),
      truncated: raw.truncated === true
    };
  }
  if (Array.isArray(raw.rows) && typeof raw.question === "string") {
    return {
      title: raw.question.replace(/_/g, " "),
      subtitle: typeof raw.year === "number" ? String(raw.year) : null,
      metrics: null,
      items: (raw.rows as WidgetRow[]).map((row) => ({ label: labelOf(row), value: valueOf(row) })),
      truncated: false
    };
  }
  return null;
}

function ChartWidget() {
  const [view, setView] = useState<ChartView | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The tool could not run.");
      return;
    }
    const next = readStructured(result, readChart);
    if (!next) {
      setFallback(textOf(result) ?? "No chart data in this result.");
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
  if (!view) return <Notice>Waiting for chart data...</Notice>;

  return (
    <WidgetFrame title={view.title} subtitle={view.subtitle ?? undefined} label={`${view.title} chart`}>
      {view.metrics ? <MetricList metrics={view.metrics} /> : null}
      <BarList items={view.items} caption={view.title} />
      {view.truncated ? (
        <p className="muted">Only the first rows are shown. Ask for a narrower range to see the rest.</p>
      ) : null}
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<ChartWidget />);
