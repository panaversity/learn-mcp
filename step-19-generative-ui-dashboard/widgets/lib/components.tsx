import type { ReactNode } from "react";
import type { WidgetStatus } from "./useWidgetData";

// Renders the three non-"ready" states every widget needs to handle
// the same way, so each widget's own render function only has to
// branch on "ready" and its own empty-data case (if any). Use like:
//   const { status, error, data } = useWidgetData<T>("Table");
//   if (status !== "ready") return <StateMessage status={status} error={error} waitingText="Waiting for data…" />;
export function StateMessage({
  status,
  error,
  waitingText,
}: {
  status: WidgetStatus;
  error: Error | null;
  waitingText: string;
}) {
  if (status === "error") return <div className="state">Couldn't connect: {error?.message}</div>;
  if (status === "connecting") return <div className="state">Connecting…</div>;
  return <div className="state">{waitingText}</div>;
}

// A small bordered container the kpi-card and report widgets use for
// each stat/section, so those two widget types share one visual unit
// instead of each inventing their own box styling.
export function Card({ children }: { children: ReactNode }) {
  return <div className="widget-card">{children}</div>;
}
