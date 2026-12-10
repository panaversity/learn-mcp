import { escapeHtml, mount } from "./inventory-widget.js";
mount("Inventory KPI dashboard", (data) => `<main><h1>Inventory overview</h1><dl><dt>Products</dt><dd>${escapeHtml(data.product_count ?? 0)}</dd><dt>Low stock</dt><dd>${escapeHtml(data.low_stock_count ?? 0)}</dd><dt>Units on hand</dt><dd>${escapeHtml(data.units_on_hand ?? 0)}</dd></dl></main>`);
