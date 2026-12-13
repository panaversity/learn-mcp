// Step 09 shared widget runtime. Standard @modelcontextprotocol/ext-apps only; no Claude/ChatGPT-specific APIs.
// Widget data = tool result (ontoolresult). Tenant safety is SERVER-side: every tool re-checks caller company + RLS.
import { App } from "@modelcontextprotocol/ext-apps";
import { applyHostTheme } from "./theme.js";
export { esc } from "./safe-html.js";
export { toolResultData } from "./tool-result.js";

export function createApp(name: string): App {
  const app = new App({ name, version: "0.0.0" }, {});
  const themeStyles = document.createElement("style");
  themeStyles.dataset.mcpAppTheme = "";
  themeStyles.textContent = `
    :root { color-scheme: light; --widget-bg: #fff; --widget-fg: #1f2937; --widget-muted: #64748b; --widget-border: #cbd5e1; --widget-accent: #2563eb; }
    :root[data-theme="dark"] { color-scheme: dark; --widget-bg: #111827; --widget-fg: #f3f4f6; --widget-muted: #a1a1aa; --widget-border: #475569; --widget-accent: #60a5fa; }
    body { margin: 0; padding: 12px; background: var(--widget-bg); color: var(--widget-fg); font: 14px/1.5 system-ui, sans-serif; }
    table { width: 100%; border-collapse: collapse; } th, td { padding: 8px; border-bottom: 1px solid var(--widget-border); text-align: left; }
    .muted { color: var(--widget-muted); } .bar { min-height: 12px; background: var(--widget-accent); border-radius: 4px; }
    label { display: block; margin: 8px 0; } input, button { box-sizing: border-box; padding: 8px; color: var(--widget-fg); background: var(--widget-bg); border: 1px solid var(--widget-border); border-radius: 4px; }
    button { cursor: pointer; } button:focus-visible, input:focus-visible { outline: 2px solid var(--widget-accent); outline-offset: 2px; }
  `;
  document.head.append(themeStyles);
  applyHostTheme(app, document.documentElement);
  return app;
}
