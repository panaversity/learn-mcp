/**
 * SalesChart: the screen for `get_sales_summary` and the chart card in the
 * dashboard's vocabulary.
 *
 * The tool groups by month, product or customer; the shape of a row changes with
 * the grouping, so the label is read from whichever key is present. The drawing
 * itself lives in `_cards.tsx`, so this page is only the mapping from that
 * tool's payload to a `ChartCard`.
 */
import { createRoot } from "react-dom/client";
import { ChartCard, Screen } from "./_cards";
import { WidgetStatus, companyOf, money, useWidget } from "./_shared";

type SummaryRow = {
  month?: string;
  product?: string;
  customer?: string;
  orders: number;
  units_sold?: number;
  revenue: number;
};

function labelOf(row: SummaryRow): string {
  return row.month ?? row.product ?? row.customer ?? "—";
}

function SalesChart() {
  const state = useWidget("StockroomSalesChart");
  const rows = (state.payload?.rows ?? []) as SummaryRow[];
  const groupBy = typeof state.payload?.group_by === "string" ? state.payload.group_by : "row";
  const revenue = state.payload?.revenue;

  const chartRows = rows.map((row) => ({
    label: labelOf(row),
    value: Number(row.revenue) || 0,
  }));

  return (
    <Screen title={`Sales by ${groupBy}`} subtitle={companyOf(state.payload)}>
      <WidgetStatus state={state}>
        <ChartCard
          title={`Revenue by ${groupBy}`}
          labelKey="label"
          valueKey="value"
          rows={chartRows}
        />
        <div className="total">
          <span>Revenue across these rows</span>
          <span>{money(revenue)}</span>
        </div>
      </WidgetStatus>
    </Screen>
  );
}

createRoot(document.getElementById("root")!).render(<SalesChart />);
