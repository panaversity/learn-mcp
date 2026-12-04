/**
 * OrdersTable: the screen for `list_orders`, drawn with the shared table card.
 *
 * The model still gets the markdown table in the tool's text content, so a host
 * without MCP Apps support loses nothing. This page is the same data as a real
 * table, plus a footer that says whether another page exists.
 */
import { createRoot } from "react-dom/client";
import { Screen, TableCard } from "./_cards";
import { WidgetStatus, companyOf, useWidget } from "./_shared";

type OrderRow = {
  order_id: string;
  order_date: string;
  customer: string;
  city?: string;
  lines: number;
  units: number;
  total: number;
};

const COLUMNS = [
  { key: "order_date", label: "Date", format: "text" as const },
  { key: "order_id", label: "Order", format: "text" as const },
  { key: "customer", label: "Customer", format: "text" as const },
  { key: "city", label: "City", format: "text" as const },
  { key: "lines", label: "Lines", format: "count" as const },
  { key: "units", label: "Units", format: "count" as const },
  { key: "total", label: "Total", format: "money" as const },
];

function OrdersTable() {
  const state = useWidget("StockroomOrders");
  const rows = (state.payload?.rows ?? []) as OrderRow[];
  const hasMore = state.payload?.has_more === true;

  return (
    <Screen title="Orders" subtitle={companyOf(state.payload)}>
      <WidgetStatus state={state}>
        <TableCard
          title="Orders, newest first"
          columns={COLUMNS}
          rows={rows as unknown as Record<string, unknown>[]}
          note={
            rows.length === 0
              ? "This company has no orders yet."
              : `${rows.length} order${rows.length === 1 ? "" : "s"} on this page${
                  hasMore
                    ? ". More pages exist: ask for the next page and the same table continues."
                    : ". That is the last page."
                }`
          }
        />
      </WidgetStatus>
    </Screen>
  );
}

createRoot(document.getElementById("root")!).render(<OrdersTable />);
