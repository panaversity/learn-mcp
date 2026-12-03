import { createRoot } from "react-dom/client";
import { useWidgetData } from "./lib/useWidgetData";
import { StateMessage } from "./lib/components";
import { injectStyle } from "./lib/theme";

// Generic, reusable table widget - rendered for list_orders,
// list_company_members and list_recent_events (see each tool's
// _meta.ui.resourceUri in src/index.ts). Unlike the sales-chart widget,
// a table has no fixed column set across its different tools, so the
// tool's own structuredContent names its columns explicitly instead of
// this widget assuming one row shape.
interface TableColumn {
  key: string;
  label: string;
}

interface TableResult {
  columns: TableColumn[];
  rows: Array<Record<string, unknown>>;
  nextCursor?: string | null;
  emptyText?: string;
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function Table() {
  const { status, error, data } = useWidgetData<TableResult>("Table");

  if (status !== "ready") return <StateMessage status={status} error={error} waitingText="Waiting for data…" />;
  if (data!.rows.length === 0) return <div className="state">{data!.emptyText ?? "No results."}</div>;

  const { columns, rows, nextCursor } = data!;

  return (
    <div>
      <table>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key}>{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((column) => (
                <td key={column.key}>{formatCell(row[column.key])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {nextCursor && <div className="state">More results exist - ask for the next page.</div>}
    </div>
  );
}

injectStyle(`
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--color-border-default, #e3e6ea); }
  th { color: var(--color-text-secondary, #5a6270); font-weight: 600; }
`);

createRoot(document.getElementById("root")!).render(<Table />);
