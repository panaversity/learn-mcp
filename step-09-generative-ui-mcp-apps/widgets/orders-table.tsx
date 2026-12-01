/**
 * OrdersTable: the screen for `list_orders`.
 *
 * The model still gets the markdown table in the tool's text content, so a host
 * without MCP Apps support loses nothing. This page is the same data drawn as a
 * real table: sticky header, aligned numbers, a footer that says whether another
 * page exists.
 */
import { createRoot } from "react-dom/client";
import { WidgetStatus, companyOf, count, money, useWidget } from "./_shared";

type OrderRow = {
  order_id: string;
  order_date: string;
  customer: string;
  city?: string;
  lines: number;
  units: number;
  total: number;
};

function OrdersTable() {
  const state = useWidget("StockroomOrders");
  const rows = (state.payload?.rows ?? []) as OrderRow[];
  const company = companyOf(state.payload);
  const hasMore = state.payload?.has_more === true;

  return (
    <div className="wrap">
      <div className="head">
        <h2>Orders</h2>
        {company ? <span className="company">{company}</span> : null}
      </div>

      <WidgetStatus state={state}>
        {rows.length === 0 ? (
          <p className="note">This company has no orders yet.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>City</th>
                  <th className="num">Lines</th>
                  <th className="num">Units</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.order_id}>
                    <td>{row.order_date}</td>
                    <td>{row.order_id}</td>
                    <td>{row.customer}</td>
                    <td>{row.city ?? "—"}</td>
                    <td className="num">{count(row.lines)}</td>
                    <td className="num">{count(row.units)}</td>
                    <td className="num">{money(row.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="note">
          {rows.length} order{rows.length === 1 ? "" : "s"} on this page
          {hasMore
            ? ". More pages exist: ask for the next page and the same table continues."
            : ". That is the last page."}
        </p>
      </WidgetStatus>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<OrdersTable />);
