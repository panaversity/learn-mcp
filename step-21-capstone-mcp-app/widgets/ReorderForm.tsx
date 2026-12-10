import { App } from "@modelcontextprotocol/ext-apps";
import { escapeHtml } from "./inventory-widget.js";

type Row = Record<string, unknown>;
type ToolResult = { structuredContent?: { rows?: Row[]; ok?: boolean; id?: string; message?: string }; content?: Array<{ text?: string }>; isError?: boolean };

const app = new App({ name: "Inventory reorder form", version: "0.0.0" }, {});
const root = document.getElementById("root");
if (!root) throw new Error("Widget root is missing.");

function rowsFrom(result: ToolResult): Row[] {
  if (Array.isArray(result.structuredContent?.rows)) return result.structuredContent.rows;
  try {
    const parsed = JSON.parse(result.content?.[0]?.text ?? "{}") as { rows?: Row[] };
    return Array.isArray(parsed.rows) ? parsed.rows : [];
  } catch { return []; }
}

// The widget bundle is an iife, so no top-level await: connect and load inside one async entry.
async function main(): Promise<void> {
  await app.connect();

  let products: Row[] = [];
  try {
    const [stockResult, supplierResult] = await Promise.all([
      (app as any).callServerTool({ name: "list_inventory", arguments: { limit: 100 } }) as Promise<ToolResult>,
      (app as any).callServerTool({ name: "list_suppliers", arguments: { limit: 100 } }) as Promise<ToolResult>,
    ]);
    products = rowsFrom(stockResult);
    const suppliers = rowsFrom(supplierResult);
    const lowStock = products.filter((p) => p.needs_reorder === true);
    root.innerHTML = `<main><h1>Prepare a draft reorder</h1>
      <p>${lowStock.length} product(s) are at or below their reorder point. Creating this draft does not send it to a supplier.</p>
      <form id="reorder" aria-label="Create draft purchase order">
        <label>Supplier <select name="supplier_id" required><option value="">Choose a supplier</option>${suppliers.map((s) => `<option value="${escapeHtml(s.supplier_id)}">${escapeHtml(s.name)} — ${escapeHtml(s.payment_terms)}</option>`).join("")}</select></label>
        <label>Product <select name="product_id" required><option value="">Choose a product</option>${products.map((p) => `<option value="${escapeHtml(p.product_id)}">${escapeHtml(p.name)} (${escapeHtml(p.sku)})${p.needs_reorder ? " — low stock" : ""}</option>`).join("")}</select></label>
        <label>Quantity <input name="quantity" type="number" min="1" max="100000" step="1" value="1" required></label>
        <label>Unit cost <input name="unit_cost" type="number" min="0" max="10000000" step="0.01" value="0" required></label>
        <button type="submit" ${suppliers.length && products.length ? "" : "disabled"}>Create draft</button>
        <p id="message" role="status" aria-live="polite"></p>
      </form></main>`;
  } catch {
    root.textContent = "Could not load company inventory and suppliers. Retry from the chat.";
  }

  document.getElementById("reorder")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const message = document.getElementById("message");
    if (!message) return;
    const quantity = Number(data.get("quantity"));
    const unitCost = Number(data.get("unit_cost"));
    if (!Number.isSafeInteger(quantity) || quantity < 1 || !Number.isFinite(unitCost) || unitCost < 0) {
      message.textContent = "Enter a whole quantity above zero and a non-negative unit cost.";
      return;
    }
    try {
      const result = await (app as any).callServerTool({
        name: "create_purchase_order",
        arguments: {
          supplier_id: String(data.get("supplier_id")),
          items: [{ product_id: String(data.get("product_id")), quantity, unit_cost: unitCost }],
        },
      }) as ToolResult;
      const id = result.structuredContent?.id;
      message.textContent = result.isError || !result.structuredContent?.ok
        ? `Could not create the draft: ${result.content?.[0]?.text ?? result.structuredContent?.message ?? "check your role and selected values"}`
        : `Draft purchase order ${id ?? "created"}. It has not been sent.`;
    } catch {
      message.textContent = "Could not create the draft. Retry from the chat.";
    }
  });
}

void main();
