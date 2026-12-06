/**
 * The stock table: what is on the shelf, right now.
 *
 * The one screen a stockroom worker asks for most often. It is a fixed screen,
 * not a dashboard, because the question is always the same: how many of each
 * product, and which ones need attention. The server decides the rows and the
 * order; this page only draws them.
 *
 * Everything here is data from the database. It is rendered as text nodes, never
 * as HTML, so a product called `<img onerror=...>` is a strange-looking table
 * cell, not script running in the chat.
 */
import { createRoot } from "react-dom/client";
import { Screen, TableCard } from "./_cards";
import { WidgetStatus, companyOf, count, money, useWidget } from "./_shared";

type Product = {
  sku: string;
  name: string;
  category: string;
  unit: string;
  supplier: string;
  cost: number;
  price: number;
  reorder_point: number;
  target_stock: number;
  on_hand: number;
  status: "out" | "low" | "ok";
};

const STATUS_LABEL: Record<Product["status"], string> = {
  out: "Out of stock",
  low: "Low",
  ok: "In stock",
};

function StockTable() {
  const state = useWidget("StockroomStockTable");
  const products = (state.payload?.products ?? []) as Product[];
  const company = companyOf(state.payload);
  const title = typeof state.payload?.title === "string" ? state.payload.title : "Stock on hand";
  const note = typeof state.payload?.note === "string" ? state.payload.note : "";

  const low = products.filter((product) => product.status === "low").length;
  const out = products.filter((product) => product.status === "out").length;
  const atCost = products.reduce((sum, product) => sum + product.on_hand * product.cost, 0);

  return (
    <Screen title={title} subtitle={company}>
      <WidgetStatus state={state}>
        <div className="kpis">
          <div className="kpi">
            <span className="kpi-label">Products</span>
            <span className="kpi-value">{count(products.length)}</span>
          </div>
          <div className="kpi">
            <span className="kpi-label">Low</span>
            <span className="kpi-value">{count(low)}</span>
          </div>
          <div className="kpi">
            <span className="kpi-label">Out of stock</span>
            <span className="kpi-value">{count(out)}</span>
          </div>
          <div className="kpi">
            <span className="kpi-label">Value at cost</span>
            <span className="kpi-value">{money(atCost)}</span>
          </div>
        </div>

        {/*
          A list, not a table: a chat panel is about 400 px wide, and eight
          columns would either be cut off or force a sideways scroll. The name
          gets the width, and the count and its state sit on the right.
        */}
        <div className="list">
          {products.length === 0 ? (
            <div className="list-row">No products in this company yet.</div>
          ) : (
            products.map((product) => (
              <div className="list-row" key={product.sku}>
                <div>
                  <span className="row-title">{product.name}</span>
                  <span className="sub mono">
                    {product.sku} · {product.category}
                    {product.supplier ? ` · ${product.supplier}` : ""} · reorder at{" "}
                    {count(product.reorder_point)}
                  </span>
                </div>
                <div className="row-end">
                  <span className="row-value">
                    {count(product.on_hand)} {product.unit}
                  </span>
                  <span className={`badge ${product.status}`}>{STATUS_LABEL[product.status]}</span>
                </div>
              </div>
            ))
          )}
        </div>

        <p className="note">
          {note ||
            "On hand is the sum of this product's stock movements, not a number someone typed. Reorder at and target come from the product's own rule."}
        </p>
      </WidgetStatus>
    </Screen>
  );
}

createRoot(document.getElementById("root")!).render(<StockTable />);
