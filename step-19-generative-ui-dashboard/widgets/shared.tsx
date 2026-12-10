// Step 19 shared widget runtime. Standard @modelcontextprotocol/ext-apps only; no Claude/ChatGPT-specific APIs.
// Widget data comes from the tool result (ontoolresult); tenant safety is SERVER-side (every tool re-checks the
// caller's company and RLS enforces it). Widgets never take an org/user id and never touch the database.
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import type { ReactNode } from "react";

export function createApp(name: string): App {
  return new App({ name, version: "0.0.0" }, {});
}

/** Tool result -> structured payload, with a JSON-text fallback for hosts that only forward content. */
export function toolData(result: any): any {
  if (result?.structuredContent) return result.structuredContent;
  for (const part of result?.content ?? []) {
    if (part?.type === "text" && typeof part.text === "string") {
      try { return JSON.parse(part.text); } catch { /* not JSON: keep looking */ }
    }
  }
  return {};
}

/** Normalize a sales-summary-like payload into chart groups (groups[], or rows[] from a fixed question). */
export function groupsFrom(data: any): Array<{ key: string; label: string; revenue: number; orders: number; units: number }> {
  if (Array.isArray(data?.groups)) return data.groups;
  if (Array.isArray(data?.rows)) {
    return data.rows.map((row: any) => ({
      key: String(row.product_id ?? row.customer_id ?? row.category ?? row.city ?? "item"),
      label: String(row.name ?? row.category ?? row.city ?? row.product_id ?? row.customer_id ?? "Item"),
      revenue: Number(row.revenue ?? row.avg_charged_price ?? row.average_order_value ?? 0),
      orders: Number(row.orders ?? 0),
      units: Number(row.units ?? 0),
    }));
  }
  return [];
}

export interface WidgetProps { data: any; app: App }

/**
 * Mount one widget: React view + MCP App connection + host theming in one place.
 * Each page is a self-contained bundle, so this helper is shared by all five widgets.
 */
export async function mountWidget(name: string, View: (props: WidgetProps) => ReactNode): Promise<void> {
  const app = createApp(name);
  const root = createRoot(document.getElementById("root")!);
  let data: any = {};
  const render = () => root.render(<View data={data} app={app} />);

  const applyTheme = (theme?: string) => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme === "dark" ? "dark" : "light";
  };

  app.ontoolresult = (result) => { data = toolData(result); render(); };
  app.addEventListener("hostcontextchanged", (ctx) => applyTheme(ctx.theme));

  render();
  await app.connect();
  applyTheme(app.getHostContext()?.theme);
}
