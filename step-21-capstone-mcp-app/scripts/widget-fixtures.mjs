/**
 * Sample payloads for looking at the screens outside a chat.
 *
 * `npm run preview:widgets` builds each widget twice: the normal page the Worker
 * serves, and a copy under `widgets/dist/preview/` with one of these payloads
 * injected as `window.__STOCKROOM_PREVIEW__`. That is how a layout is checked
 * without connecting to Claude or ChatGPT. The fixture is a development aid; the
 * deployed page never includes it.
 */
const product = (sku, name, category, unit, supplier, onHand, reorderPoint, targetStock, cost, price) => ({
  sku,
  name,
  category,
  unit,
  supplier,
  supplier_id: supplier === "Harbor Fasteners" ? "sup-harbor" : supplier === "Cedar & Co. Cleaning" ? "sup-cedar" : "sup-northwind",
  on_hand: onHand,
  reorder_point: reorderPoint,
  target_stock: targetStock,
  cost,
  price,
  status: onHand <= 0 ? "out" : onHand <= reorderPoint ? "low" : "ok",
});

const products = [
  product("PAP-A4-500", "A4 copy paper, 500 sheets", "Paper", "ream", "Northwind Paper Co.", 18, 40, 120, 3.4, 5.99),
  product("ENV-DLX-50", "DL envelopes, box of 50", "Paper", "box", "Northwind Paper Co.", 0, 30, 90, 2.15, 4.25),
  product("BOX-M-25", "Shipping box, medium, 25 pack", "Packing", "pack", "Northwind Paper Co.", 4, 10, 30, 8.4, 15.99),
  product("SCR-3X20", "Wood screws 3 x 20 mm, 200 pack", "Fasteners", "pack", "Harbor Fasteners", 12, 25, 80, 1.8, 3.95),
  product("BOLT-M8", "Hex bolts M8, 50 pack", "Fasteners", "pack", "Harbor Fasteners", 9, 15, 45, 3.2, 6.75),
  product("GLV-NIT-M", "Nitrile gloves, medium, box of 100", "Safety", "box", "Cedar & Co. Cleaning", 7, 20, 60, 5.6, 11.5),
  product("PAP-LGL-500", "Legal paper, 500 sheets", "Paper", "ream", "Northwind Paper Co.", 34, 20, 60, 4.1, 7.49),
  product("TAPE-PKG-48", "Packing tape, 48 mm", "Packing", "roll", "Northwind Paper Co.", 145, 60, 200, 0.95, 2.25),
];

const reorderItems = products
  .filter((item) => item.status !== "ok")
  .map((item) => ({
    sku: item.sku,
    name: item.name,
    supplier: item.supplier,
    supplier_id: item.supplier_id,
    on_hand: item.on_hand,
    reorder_point: item.reorder_point,
    target_stock: item.target_stock,
    suggested: Math.max(0, item.target_stock - item.on_hand),
    unit_cost: item.cost,
  }));

export default {
  "stock-table": {
    company: "Northwind Hardware",
    title: "Stock on hand",
    note: "8 products: 2 low, 1 out of stock.",
    products,
  },
  "reorder-form": {
    company: "Northwind Hardware",
    items: reorderItems,
    suppliers: [
      { supplier_id: "sup-northwind", name: "Northwind Paper Co." },
      { supplier_id: "sup-harbor", name: "Harbor Fasteners" },
      { supplier_id: "sup-cedar", name: "Cedar & Co. Cleaning" },
    ],
  },
  "po-card": {
    company: "Northwind Hardware",
    purchase_order: {
      reference: "PO-4F2A9C71",
      status: "pending_approval",
      supplier: "Northwind Paper Co.",
      note: "Deliver to the back door before noon.",
      total: 758.7,
      created_by: "Ali Raza",
      approved_by: null,
      created_at: "2026-12-06T09:15:00.000Z",
      approved_at: null,
      received_at: null,
      lines: [
        { sku: "PAP-A4-500", name: "A4 copy paper, 500 sheets", quantity: 102, unit_cost: 3.4, line_total: 346.8 },
        { sku: "ENV-DLX-50", name: "DL envelopes, box of 50", quantity: 90, unit_cost: 2.15, line_total: 193.5 },
        { sku: "BOX-M-25", name: "Shipping box, medium, 25 pack", quantity: 26, unit_cost: 8.4, line_total: 218.4 },
      ],
    },
  },
  "inventory-dashboard": {
    company: "Northwind Hardware",
    intent: "overview",
    title: "Stockroom overview",
    subtitle: "8 products, 5 need attention",
    cards: [
      { kind: "kpi", id: "products", title: "Products tracked", value: 8, format: "count" },
      { kind: "kpi", id: "low", title: "Below reorder point", value: 5, format: "count", note: "1 out of stock" },
      { kind: "kpi", id: "value", title: "Stock value at cost", value: 1245.2, format: "money" },
      { kind: "kpi", id: "retail", title: "Value at retail", value: 2480.75, format: "money" },
      {
        kind: "table",
        id: "low-stock",
        title: "Needs reordering",
        columns: [
          { key: "name", label: "Product" },
          { key: "on_hand", label: "On hand", format: "count" },
          { key: "suggested", label: "Order", format: "count" },
        ],
        rows: reorderItems.map((item) => ({
          name: item.name,
          on_hand: item.on_hand,
          suggested: item.suggested,
        })),
      },
      {
        kind: "chart",
        id: "value-by-category",
        title: "Stock value by category (at cost)",
        label_key: "category",
        value_key: "value",
        format: "money",
        rows: [
          { category: "Paper", value: 258.4 },
          { category: "Fasteners", value: 51.3 },
          { category: "Safety", value: 39.2 },
          { category: "Packing", value: 30.6 },
        ],
      },
      {
        kind: "report",
        id: "reading",
        title: "What this means",
        body: "Reorder 5 products to reach the company's targets. The suggested quantities use each product's own reorder rule, not a guess. Open the reorder screen when you are ready to place the orders.",
        tone: "warning",
      },
    ],
  },
};
