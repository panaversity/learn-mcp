import { App } from "@modelcontextprotocol/ext-apps";

type JsonRecord = Record<string, unknown>;
const root = document.getElementById("app");
const screen = document.body.dataset.screen ?? "stock-table";
const app = new App({ name: "Stockroom Inventory", version: "0.4.0" });
let organizationId = "";
let latestData: unknown;

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] ?? char);
}

function parseResult(result: { structuredContent?: unknown; content?: Array<{type:string;text?:string}> }): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content?.find((item) => item.type === "text")?.text;
  if (!text) return null;
  try { return JSON.parse(text) as unknown; } catch { return text; }
}

function rowsFrom(value: unknown): JsonRecord[] {
  if (Array.isArray(value)) return value.filter((item): item is JsonRecord => !!item && typeof item === "object");
  if (value && typeof value === "object" && "suppliers" in value) {
    const list = (value as { suppliers?: unknown }).suppliers;
    return Array.isArray(list) ? list as JsonRecord[] : [];
  }
  return [];
}

function renderStock(value: unknown) {
  const rows = rowsFrom(value);
  if (!root) return;
  root.innerHTML = `
    <header><div><p class="eyebrow">STOCKROOM / INVENTORY</p><h1>Stock levels</h1><p class="muted">On-hand quantities and reorder alerts for your company.</p></div><button id="refresh">Refresh</button></header>
    <section class="toolbar"><input id="filter" placeholder="Filter by SKU or product name"><span>${rows.length} products</span></section>
    <div class="table-wrap"><table><thead><tr><th>Product</th><th>SKU</th><th>On hand</th><th>Reorder at</th><th>Status</th></tr></thead>
    <tbody id="rows">${rows.map((row) => stockRow(row)).join("")}</tbody></table></div>
    <p class="footnote">Stock is calculated from the movement ledger. A low-stock badge means on-hand is at or below the reorder point.</p>`;
  document.getElementById("refresh")?.addEventListener("click", async () => {
    await callTool("get_stock_balances", { organization_id: organizationId, only_reorder: false, limit: 100 });
  });
  document.getElementById("filter")?.addEventListener("input", (event) => {
    const q = (event.target as HTMLInputElement).value.toLowerCase();
    const filtered = rows.filter((row) => String(row.name ?? "").toLowerCase().includes(q) || String(row.sku ?? "").toLowerCase().includes(q));
    const tbody = document.getElementById("rows");
    if (tbody) tbody.innerHTML = filtered.map(stockRow).join("");
  });
}
function stockRow(row: JsonRecord): string {
  const low = row.needs_reorder === true;
  return `<tr><td><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.unit)}</small></td><td>${escapeHtml(row.sku)}</td><td class="numeric">${escapeHtml(row.quantity_on_hand)}</td><td class="numeric">${escapeHtml(row.reorder_point)}</td><td><span class="pill ${low ? "warn" : "ok"}">${low ? "Reorder" : "Healthy"}</span></td></tr>`;
}

function renderReorder(value: unknown) {
  if (!root) return;
  const data = value && typeof value === "object" ? value as JsonRecord : {};
  if (data.id) {
    root.innerHTML = `<section class="success"><p class="eyebrow">PURCHASE ORDER CREATED</p><h1>Draft saved</h1><p>Order <strong>${escapeHtml(data.order_number)}</strong> is now a draft. It has not been submitted or sent.</p><p class="muted">Draft ID: ${escapeHtml(data.id)}</p></section>`;
    return;
  }
  root.innerHTML = `
    <header><div><p class="eyebrow">STOCKROOM / PURCHASING</p><h1>Reorder draft</h1><p class="muted">Prepare a draft purchase order. Nothing is sent to a supplier.</p></div></header>
    <form id="reorder">
      <label>Supplier ID<input name="supplier_id" required value="${escapeHtml(data.supplier_id)}" placeholder="Select a supplier ID"></label>
      <label>Product ID<input name="product_id" required value="${escapeHtml((Array.isArray(data.items) ? (data.items[0] as JsonRecord)?.product_id : "") ?? "")}" placeholder="Select a product ID"></label>
      <div class="grid"><label>Quantity<input name="quantity" type="number" min="0.001" step="0.001" required value="${escapeHtml((Array.isArray(data.items) ? (data.items[0] as JsonRecord)?.quantity_ordered : "") ?? "")}"></label>
      <label>Unit cost<input name="unit_cost" type="number" min="0" step="0.01" value="0"></label></div>
      <label>Order number (optional)<input name="order_number" placeholder="Auto-generate"></label>
      <button type="submit">Create draft purchase order</button><p id="form-error" class="error"></p>
    </form>
    <p class="footnote">Your organization membership is checked again when the form is submitted. Only managers can create purchase orders.</p>`;
  document.getElementById("reorder")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget as HTMLFormElement);
    const item = {
      product_id: String(form.get("product_id")),
      quantity_ordered: Number(form.get("quantity")),
      unit_cost: Number(form.get("unit_cost") || 0),
    };
    try {
      const result = await callTool("create_purchase_order", {
        organization_id: organizationId,
        supplier_id: String(form.get("supplier_id")),
        order_number: String(form.get("order_number") || "") || undefined,
        items: [item],
      });
      const parsed = parseResult(result);
      if (parsed) renderReorder(parsed);
    } catch (error) {
      const node = document.getElementById("form-error");
      if (node) node.textContent = error instanceof Error ? error.message : "Could not create draft.";
    }
  });
}

function renderPurchaseOrders(value: unknown) {
  const rows = rowsFrom(value);
  if (!root) return;
  root.innerHTML = `
    <header><div><p class="eyebrow">STOCKROOM / PURCHASING</p><h1>Purchase orders</h1><p class="muted">Review draft and open replenishment orders.</p></div><button id="refresh">Refresh</button></header>
    <section class="cards">${rows.length ? rows.map((row) => `<article class="order"><div><span class="pill">${escapeHtml(row.status)}</span><h2>${escapeHtml(row.order_number)}</h2><p class="muted">${escapeHtml(row.supplier_name)}</p></div><div class="order-meta"><strong>${escapeHtml(row.line_count)} lines</strong><small>${escapeHtml(row.created_at)}</small></div></article>`).join("") : "<p class='muted'>No purchase orders found.</p>"}</section>`;
  document.getElementById("refresh")?.addEventListener("click", async () => {
    await callTool("list_purchase_orders", { organization_id: organizationId, limit: 50 });
  });
}

function renderDashboard(value: unknown) {
  const data = value && typeof value === "object" ? value as JsonRecord : {};
  if (!root) return;
  const metrics = [
    ["Active products", data.active_products],
    ["Low-stock products", data.low_stock_products],
    ["Open purchase orders", data.open_purchase_orders],
  ];
  root.innerHTML = `
    <header><div><p class="eyebrow">STOCKROOM / OVERVIEW</p><h1>Inventory dashboard</h1><p class="muted">A quick view of your company's stock health.</p></div><button id="refresh">Refresh</button></header>
    <section class="kpis">${metrics.map(([label, number]) => `<article class="kpi"><p>${escapeHtml(label)}</p><strong>${escapeHtml(number ?? "—")}</strong></article>`).join("")}</section>
    <section class="panel"><h2>Recommended next step</h2><p>Run the <strong>Weekly stock check</strong> prompt to review low-stock products and open purchase orders before drafting replenishment.</p></section>`;
  document.getElementById("refresh")?.addEventListener("click", async () => {
    await callTool("get_inventory_summary", { organization_id: organizationId });
  });
}

async function callTool(name: string, args: JsonRecord) {
  const result = await app.callServerTool({ name, arguments: args });
  latestData = parseResult(result);
  render(latestData);
  return result;
}

function render(value: unknown) {
  if (screen === "stock-table") renderStock(value);
  else if (screen === "reorder-form") renderReorder(value);
  else if (screen === "purchase-order-card") renderPurchaseOrders(value);
  else if (screen === "kpi-dashboard") renderDashboard(value);
  else if (root) root.textContent = "Unknown Stockroom view.";
}

app.ontoolinput = (params) => {
  const args = params.arguments as JsonRecord | undefined;
  if (typeof args?.organization_id === "string") organizationId = args.organization_id;
  if (screen === "reorder-form" && args) renderReorder(args);
};

app.ontoolresult = (result) => {
  if (result.isError) {
    const message = result.content?.find((item) => item.type === "text")?.text ?? "The request failed.";
    if (root) root.innerHTML = `<p class="error">${escapeHtml(message)}</p>`;
    return;
  }
  latestData = parseResult(result);
  render(latestData);
};

app.onerror = (error) => {
  if (root) root.innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
};

app.connect().catch((error: unknown) => {
  if (root) root.textContent = error instanceof Error ? error.message : "Unable to connect to the host.";
});
