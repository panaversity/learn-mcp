// Step 09 shared widget runtime. Standard @modelcontextprotocol/ext-apps only; no Claude/ChatGPT-specific APIs.
// Widget data = tool result (ontoolresult). Tenant safety is SERVER-side: every tool re-checks caller company + RLS.
import { App } from "@modelcontextprotocol/ext-apps";

export function createApp(name: string): App {
  const app = new App({ name, version: "0.0.0" }, {});
  return app;
}

// host theme (follow host; light/dark). No secrets; no cross-origin fetch; only callServerTool back through host.
export function applyTheme(root: HTMLElement) {
  const apply = () => {
    const ctx = app_getContext(app);
    root.classList.toggle("dark", ctx?.theme === "dark");
  };
  let app: App | null = null;
  return { setApp(a: App) { app = a; apply(); }, apply };
}
function app_getContext(_a: App | null): { theme?: string } | null { return null; }

// minimal safe render helpers (no raw HTML injection of untrusted text)
export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
