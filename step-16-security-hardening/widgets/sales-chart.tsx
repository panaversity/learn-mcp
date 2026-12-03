/**
 * SalesChart: the screen for `get_sales_summary`.
 *
 * The tool groups by month, product or customer; the shape of a row changes with
 * the grouping, so the label is read from whichever key is present. Bars are
 * plain CSS, which keeps the page small and lets it inherit the host's colours.
 */
import { createRoot } from "react-dom/client";
import { WidgetStatus, companyOf, count, money, useWidget } from "./_shared";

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
  const company = companyOf(state.payload);
  const groupBy = typeof state.payload?.group_by === "string" ? state.payload.group_by : "row";
  const revenue = state.payload?.revenue;

  // Bars are relative to the biggest row, so a small company and a large one
  // both read well.
  const largest = rows.reduce((max, row) => Math.max(max, Number(row.revenue) || 0), 0);

  return (
    <div className="wrap">
      <div className="head">
        <h2>Sales by {groupBy}</h2>
        {company ? <span className="company">{company}</span> : null}
      </div>

      <WidgetStatus state={state}>
        {rows.length === 0 ? (
          <p className="note">No sales in this period.</p>
        ) : (
          <div className="bars" role="img" aria-label={`Revenue by ${groupBy}`}>
            {rows.map((row, index) => {
              const value = Number(row.revenue) || 0;
              const share = largest > 0 ? (value / largest) * 100 : 0;
              return (
                <div className="bar" key={`${labelOf(row)}-${index}`}>
                  <span className="label" title={labelOf(row)}>
                    {labelOf(row)}
                  </span>
                  <span className="track">
                    <span className="fill" style={{ width: `${share}%` }} />
                  </span>
                  <span className="value">
                    {money(value)}
                    {row.orders === undefined ? "" : ` · ${count(row.orders)} orders`}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <div className="total">
          <span>Revenue across these rows</span>
          <span>{money(revenue)}</span>
        </div>
      </WidgetStatus>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<SalesChart />);
