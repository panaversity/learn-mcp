import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// self-contained widget bundles -> served as ui:// resources. CSP blocks remote; no external CDN.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    rollupOptions: {
      input: { "orders-table": "widgets/OrdersTable.tsx", "sales-chart": "widgets/SalesChart.tsx", "order-form": "widgets/OrderForm.tsx", "task-status": "widgets/TaskStatus.tsx" },
      output: { inlineDynamicImports: false },
    },
  },
});
