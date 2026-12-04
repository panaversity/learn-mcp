import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Self-contained widget bundles -> served as ui:// resources. CSP blocks remote; no external CDN.
// `npm run build:widgets` uses widgets/build-widgets.mjs (single-file, one widget per build) -> widgets/dist/*.html.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    rollupOptions: {
      input: { "orders-table": "widgets/OrdersTable.tsx", "sales-chart": "widgets/SalesChart.tsx", "order-form": "widgets/OrderForm.tsx" },
      output: { inlineDynamicImports: false },
    },
  },
});
