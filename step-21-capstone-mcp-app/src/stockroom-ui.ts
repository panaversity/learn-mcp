import { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import appBundle from "./ui/dist/app.txt";

const styles = `
:root{color-scheme:light dark;font-family:Inter,ui-sans-serif,system-ui,-apple-system,sans-serif;background:transparent;color:var(--color-text-primary,#e8eef7)}
*{box-sizing:border-box}body{margin:0;padding:18px;background:var(--color-background-primary,#101827);color:var(--color-text-primary,#e8eef7)}
#app{max-width:980px;margin:auto}header{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;margin-bottom:18px}
h1{font-size:22px;line-height:1.2;margin:3px 0 6px}h2{font-size:16px;margin:8px 0}.eyebrow{font-size:10px;letter-spacing:.12em;font-weight:800;color:#6ec8f2;margin:0}
.muted,small,.footnote{color:var(--color-text-secondary,#9aabc0)}.muted{margin:0;font-size:13px}small{display:block;font-size:11px;margin-top:3px}
button{border:0;border-radius:9px;padding:10px 14px;background:#38bdf8;color:#082033;font-weight:750;cursor:pointer}
input{width:100%;padding:10px 12px;border-radius:8px;border:1px solid var(--color-border-primary,#40516b);background:var(--color-background-secondary,#17243a);color:inherit}
.toolbar{display:flex;justify-content:space-between;align-items:center;gap:12px;margin:14px 0;color:var(--color-text-secondary,#9aabc0);font-size:12px}.toolbar input{max-width:340px}
.table-wrap{overflow:auto;border:1px solid var(--color-border-primary,#34435a);border-radius:12px}
table{border-collapse:collapse;width:100%;min-width:540px;font-size:13px}th,td{text-align:left;padding:12px;border-bottom:1px solid var(--color-border-primary,#34435a)}th{font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--color-text-secondary,#9aabc0)}
.numeric{text-align:right;font-variant-numeric:tabular-nums}.pill{display:inline-block;border-radius:99px;padding:4px 9px;background:#26384f;color:#cfe4f5;font-size:11px;font-weight:700}.pill.warn{background:#573c18;color:#ffd58b}.pill.ok{background:#173f35;color:#9de4c8}
.footnote{font-size:11px;line-height:1.5;margin-top:14px}.cards{display:grid;gap:10px}.order,.kpi,.panel,.success{border:1px solid var(--color-border-primary,#34435a);border-radius:12px;padding:16px;background:var(--color-background-secondary,#17243a)}
.order{display:flex;justify-content:space-between;gap:12px;align-items:center}.order-meta{text-align:right;font-size:12px}.order-meta small{margin-top:5px}
.kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.kpi p{font-size:12px;color:var(--color-text-secondary,#9aabc0);margin:0 0 10px}.kpi strong{font-size:30px;font-variant-numeric:tabular-nums}
.panel{margin-top:14px}.panel p{font-size:13px;line-height:1.5;color:var(--color-text-secondary,#9aabc0)}
form{display:grid;gap:12px;max-width:580px}label{display:grid;gap:6px;font-size:12px;color:var(--color-text-secondary,#9aabc0)}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}.success{border-color:#287a5c}.error{color:#fca5a5;font-size:12px}
@media(max-width:520px){body{padding:12px}.kpis{grid-template-columns:1fr}.order{align-items:flex-start;flex-direction:column}.order-meta{text-align:left}.grid{grid-template-columns:1fr}}
`;

function html(screen: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stockroom Inventory</title><style>${styles}</style></head><body data-screen="${screen}"><div id="app"><p class="muted">Connecting to Stockroom…</p></div><script type="module">${appBundle}</script></body></html>`;
}

export function registerStockroomUi(server: McpServer) {
  const views = [
    ["stock-table", "ui://stockroom/stock-table.html"],
    ["reorder-form", "ui://stockroom/reorder-form.html"],
    ["purchase-order-card", "ui://stockroom/purchase-order-card.html"],
    ["kpi-dashboard", "ui://stockroom/kpi-dashboard.html"],
  ] as const;

  for (const [name, uri] of views) {
    registerAppResource(
      server,
      "stockroom-" + name,
      uri,
      { _meta: { ui: { prefersBorder: true } } },
      async (requestedUri) => ({
        contents: [{ uri: requestedUri.href, mimeType: RESOURCE_MIME_TYPE, text: html(name) }],
      }),
    );
  }
}
