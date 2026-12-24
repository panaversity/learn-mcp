import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useWidgetApp } from "../shared/app";
import { Fallback, Notice, TargetBar, WidgetFrame } from "../shared/components";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type PlanView = {
  name: string;
  priceCents: number;
  monthlyUnits: number;
  used: number;
  remaining: number;
  period: string;
};

/** Reads get_my_plan's structured content. Never offers a checkout inside the chat. */
function readPlan(raw: Record<string, unknown>): PlanView | null {
  if (typeof raw.name !== "string" || typeof raw.monthlyUnits !== "number") return null;
  return {
    name: raw.name,
    priceCents: Number(raw.priceCents ?? 0),
    monthlyUnits: raw.monthlyUnits,
    used: Number(raw.used ?? 0),
    remaining: Number(raw.remaining ?? 0),
    period: String(raw.period ?? "")
  };
}

function PlanCard() {
  const [view, setView] = useState<PlanView | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  const { isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The plan tool could not run.");
      return;
    }
    const next = readStructured(result, readPlan);
    if (!next) {
      setFallback(textOf(result) ?? "No plan data in this result.");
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
  if (!view) return <Notice>Waiting for the plan...</Notice>;

  const price = view.priceCents > 0 ? `$${(view.priceCents / 100).toFixed(2)} per month` : "Free";
  const percent = view.monthlyUnits > 0 ? view.used / view.monthlyUnits : 0;

  return (
    <WidgetFrame title="Your plan" subtitle={`${price} · ${view.period}`} label="Plan and usage">
      <TargetBar
        target={{
          label: "Monthly usage units",
          current: view.used,
          target: view.monthlyUnits,
          percent
        }}
      />
      <p className="muted">{view.remaining} units remaining this month.</p>
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<PlanCard />);
