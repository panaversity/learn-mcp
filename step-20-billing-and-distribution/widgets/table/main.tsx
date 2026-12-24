import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useWidgetApp } from "../shared/app";
import { DataTable, Fallback, Notice, WidgetFrame } from "../shared/components";
import type { WidgetColumn, WidgetRow } from "../shared/contract";
import { readStructured, textOf } from "../shared/read";
import "../shared/styles.css";

type TablePage = {
  title: string;
  caption: string;
  columns: WidgetColumn[];
  rows: WidgetRow[];
  empty: string;
  /** The next page, as a tool call the host runs as the signed-in user. */
  next: { label: string; tool: string; args: Record<string, unknown> } | null;
};

const ORDER_COLUMNS: WidgetColumn[] = [
  { key: "orderId", label: "Order" },
  { key: "orderedAt", label: "Date" },
  { key: "customerName", label: "Customer" },
  { key: "lineCount", label: "Lines", align: "right" },
  { key: "totalUnits", label: "Units", align: "right" },
  { key: "totalAmount", label: "Amount", align: "right" }
];

/** Columns from whatever keys a generic row has, keeping numbers right-aligned. */
function columnsFor(rows: WidgetRow[]): WidgetColumn[] {
  const first = rows[0];
  if (!first) return [];
  return Object.keys(first).map((key) => ({
    key,
    label: key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " "),
    align: typeof first[key] === "number" ? "right" : "left"
  }));
}

/**
 * One table for every tool that returns records: orders from list_orders
 * (with cursor paging), cited policy passages from search_sales_policy, and
 * any other rows. The tool's structuredContent is the data contract.
 */
function readTable(raw: Record<string, unknown>): TablePage | null {
  if (Array.isArray(raw.orders)) {
    const nextCursor = typeof raw.nextCursor === "string" ? raw.nextCursor : null;
    return {
      title: "Orders",
      caption: "Orders for the signed-in company",
      columns: ORDER_COLUMNS,
      rows: raw.orders as WidgetRow[],
      empty: "No orders match these filters.",
      next: nextCursor ? { label: "Load more orders", tool: "list_orders", args: { cursor: nextCursor } } : null
    };
  }
  if (Array.isArray(raw.passages)) {
    return {
      title: "Policy passages",
      caption: raw.abstained === true ? "No policy passage was close enough to the question." : "Closest passages, cited by document and line",
      columns: [
        { key: "document", label: "Document" },
        { key: "line", label: "Line", align: "right" },
        { key: "similarity", label: "Similarity", align: "right" },
        { key: "content", label: "Passage", wrap: true }
      ],
      rows: raw.passages as WidgetRow[],
      empty: "No policy passages matched this question.",
      next: null
    };
  }
  if (Array.isArray(raw.rows)) {
    const rows = raw.rows as WidgetRow[];
    return {
      title: typeof raw.question === "string" ? raw.question.replace(/_/g, " ") : "Rows",
      caption: `${rows.length} row(s)`,
      columns: columnsFor(rows),
      rows,
      empty: "No rows.",
      next: null
    };
  }
  return null;
}

function TableWidget() {
  const [page, setPage] = useState<TablePage | null>(null);
  const [rows, setRows] = useState<WidgetRow[]>([]);
  const [fallback, setFallback] = useState<string | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const { app, isConnected, error } = useWidgetApp((result) => {
    if (result.isError) {
      setToolError(textOf(result) ?? "The tool could not run.");
      return;
    }
    const next = readStructured(result, readTable);
    if (!next) {
      setFallback(textOf(result) ?? "No table data in this result.");
      return;
    }
    setRows(next.rows);
    setPage(next);
    setFallback(null);
    setToolError(null);
  });

  async function loadMore() {
    if (!app || !page?.next) return;
    setLoadingMore(true);
    setToolError(null);
    try {
      // The host runs this call as the signed-in user, so the server checks it
      // like any other tool call, and the widget never sees a token.
      const result = await app.callServerTool({ name: page.next.tool, arguments: page.next.args });
      if (result.isError) {
        setToolError(textOf(result) ?? "The tool could not load the next page.");
        return;
      }
      const next = readStructured(result, readTable);
      if (!next) {
        setToolError("The tool returned an unexpected response.");
        return;
      }
      setRows((current) => [...current, ...next.rows]);
      setPage(next);
    } catch {
      setToolError("Could not load the next page.");
    } finally {
      setLoadingMore(false);
    }
  }

  if (error) return <Notice tone="error">Could not connect to the host: {error.message}</Notice>;
  if (!isConnected) return <Notice>Connecting to the host...</Notice>;
  if (fallback) return <Fallback text={fallback} />;
  if (!page) return <Notice>Waiting for data...</Notice>;

  return (
    <WidgetFrame title={page.title} subtitle={`${rows.length} row(s) shown`} label={page.title}>
      {toolError ? <Notice tone="error" role="alert">{toolError}</Notice> : null}
      <DataTable columns={page.columns} rows={rows} caption={page.caption} empty={page.empty} />
      <footer className="widget-footer">
        {page.next ? (
          <button type="button" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? "Loading..." : page.next.label}
          </button>
        ) : (
          <span className="muted">End of results</span>
        )}
      </footer>
    </WidgetFrame>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Widget root element is missing.");
createRoot(root).render(<TableWidget />);
