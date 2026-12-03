import { createRoot } from "react-dom/client";
import { useState } from "react";
import { useWidgetData } from "./lib/useWidgetData";
import { StateMessage, Card } from "./lib/components";
import { injectStyle } from "./lib/theme";

// A job/report status widget with optional follow-up actions (e.g.
// "Approve"), each of which calls back through the host rather than
// doing anything itself - the same app.callServerTool pattern the Form
// widget uses for create_order. Not yet wired to a tool (see
// DASHBOARD.md): start_sales_report/get_report_status/approve_report
// and bulk_import_orders/get_import_status, wired in a later prompt,
// will be its consumers.
type ReportStatus = "pending" | "running" | "waiting_approval" | "approved" | "done" | "failed";

interface ReportAction {
  label: string;
  tool: string;
  arguments?: Record<string, unknown>;
}

interface ReportResult {
  title: string;
  status: ReportStatus;
  summary?: string;
  actions?: ReportAction[];
}

const STATUS_LABEL: Record<ReportStatus, string> = {
  pending: "Pending",
  running: "Running",
  waiting_approval: "Waiting for your approval",
  approved: "Approved",
  done: "Done",
  failed: "Failed",
};

function Report() {
  const { status, error, data, app } = useWidgetData<ReportResult>("Report");
  const [actionState, setActionState] = useState<{ kind: "idle" | "running" | "error"; message?: string }>({
    kind: "idle",
  });

  if (status !== "ready") return <StateMessage status={status} error={error} waitingText="Waiting for the report…" />;

  const report = data!;

  async function runAction(action: ReportAction) {
    if (!app) return;
    setActionState({ kind: "running" });
    try {
      const result = await app.callServerTool({ name: action.tool, arguments: action.arguments ?? {} });
      const text = result.content.find((c) => c.type === "text")?.text ?? "";
      if (result.isError) {
        setActionState({ kind: "error", message: text });
        return;
      }
      setActionState({ kind: "idle" });
      app.sendMessage({ role: "user", content: [{ type: "text", text }] });
    } catch (err) {
      setActionState({ kind: "error", message: err instanceof Error ? err.message : "Something went wrong." });
    }
  }

  return (
    <Card>
      <div className="report-title">{report.title}</div>
      <div className={`report-status report-status-${report.status}`}>{STATUS_LABEL[report.status]}</div>
      {report.summary && <div className="report-summary">{report.summary}</div>}
      {report.actions && report.actions.length > 0 && (
        <div className="report-actions">
          {report.actions.map((action) => (
            <button
              type="button"
              key={action.label}
              disabled={actionState.kind === "running"}
              onClick={() => runAction(action)}
            >
              {actionState.kind === "running" ? "Working…" : action.label}
            </button>
          ))}
        </div>
      )}
      {actionState.kind === "error" && <div className="status error">{actionState.message}</div>}
    </Card>
  );
}

injectStyle(`
  .widget-card { border: 1px solid var(--color-border-default, #e3e6ea); border-radius: 8px; padding: 12px 14px; }
  .report-title { font-weight: 600; color: var(--color-text-primary, #0f1111); margin-bottom: 4px; }
  .report-status { display: inline-block; font-size: 12px; padding: 2px 8px; border-radius: 10px;
    background: var(--color-border-default, #e3e6ea); color: var(--color-text-secondary, #5a6270); margin-bottom: 6px; }
  .report-status-done, .report-status-approved { color: #2a7a3f; }
  .report-status-failed { color: #a62b2b; }
  .report-summary { color: var(--color-text-secondary, #5a6270); margin-bottom: 8px; }
  .report-actions button { background: var(--color-accent, #6a5acd); color: white; border: none; border-radius: 6px;
    padding: 6px 12px; font-size: 13px; cursor: pointer; margin-right: 6px; }
  .report-actions button:disabled { opacity: 0.5; cursor: default; }
  .status { margin-top: 8px; padding: 8px 10px; border-radius: 6px; font-size: 13px; }
  .status.error { background: rgba(220, 70, 70, 0.12); color: #a62b2b; }
`);

createRoot(document.getElementById("root")!).render(<Report />);
