import { App } from "@modelcontextprotocol/ext-apps";
type Row = Record<string, unknown>;
type Data = { rows?: Row[]; id?: string; message?: string; product_count?: number; low_stock_count?: number; units_on_hand?: number };
export const app = (name: string) => new App({ name, version: "0.0.0" }, {});
export const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
export function mount(name: string, render: (data: Data) => string) {
  const host = app(name); const root = document.getElementById("root");
  if (!root) throw new Error("Widget root is missing.");
  host.ontoolresult = (result: { structuredContent?: unknown; content?: Array<{ text?: string }> }) => {
    let parsed: unknown = result?.structuredContent;
    if (!parsed) { try { parsed = JSON.parse(result?.content?.[0]?.text ?? "{}"); } catch { parsed = {}; } }
    root.innerHTML = render(parsed && typeof parsed === "object" ? parsed as Data : {});
  };
  void host.connect();
}
