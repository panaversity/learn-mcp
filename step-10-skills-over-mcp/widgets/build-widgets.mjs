// Build each MCP Apps widget as ONE self-contained HTML file (no shared chunks) into widgets/dist.
// Single-input + inlineDynamicImports + viteSingleFile; CSP blocks remote; no external CDN.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { rmSync, mkdirSync } from "node:fs";

const root = dirname(fileURLToPath(import.meta.url)); // .../widgets
const outDir = join(root, "dist");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const widgets = [
  ["orders-table", "orders-table.html"],
  ["sales-chart", "sales-chart.html"],
  ["order-form", "order-form.html"],
];

for (const [name, input] of widgets) {
  await build({
    root,
    configFile: false,
    plugins: [react(), viteSingleFile({ useRecommendedBuildConfig: true })],
    build: {
      outDir,
      emptyOutDir: false, // build one widget at a time; cleared once above
      cssCodeSplit: false,
      rollupOptions: { input: join(root, input), output: { inlineDynamicImports: true } },
    },
  });
}
console.log("built", widgets.map((w) => w[0]).join(", "), "->", outDir);
