import { escapeHtml, mount } from "./inventory-widget.js";
mount("Stock table", (data) => {
  const rows = Array.isArray(data.rows) ? data.rows : [];
  return `<main><h1>Stock</h1><table><thead><tr><th>SKU</th><th>Product</th><th>On hand</th><th>Reorder at</th></tr></thead><tbody>${rows.map((r: any) => `<tr><td>${escapeHtml(r.sku)}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.quantity_on_hand)}</td><td>${escapeHtml(r.reorder_point)}</td></tr>`).join("")}</tbody></table><p>${rows.length} products</p></main>`;
});
