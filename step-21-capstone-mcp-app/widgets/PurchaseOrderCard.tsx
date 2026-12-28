import { escapeHtml, mount } from "./inventory-widget.js";

mount("Purchase orders", (data) => {
  const rows = Array.isArray(data.rows) ? data.rows : [];
  if (rows.length) {
    return `<main><h1>Purchase orders</h1><table><thead><tr><th>Supplier</th><th>Status</th><th>Items</th></tr></thead><tbody>${rows.map((order: any) => {
      const items = Array.isArray(order.items) ? order.items : [];
      const itemSummary = items.map((item: any) => `${escapeHtml(item.product_name)} (${escapeHtml(item.sku)}): ${escapeHtml(item.quantity)}`).join("; ");
      return `<tr><td>${escapeHtml(order.supplier_name)}</td><td>${escapeHtml(order.status)}</td><td>${itemSummary}</td></tr>`;
    }).join("")}</tbody></table><p>${rows.length} purchase order(s). Drafts are not sent to suppliers.</p></main>`;
  }
  if (data.id) {
    return `<main><h1>Draft purchase order created</h1><p>Reference: ${escapeHtml(data.id)}</p><p>It is a draft only; it has not been sent to a supplier.</p></main>`;
  }
  return `<main><h1>Purchase orders</h1><p>${escapeHtml(data.message ?? "No purchase order details were returned.")}</p></main>`;
});
