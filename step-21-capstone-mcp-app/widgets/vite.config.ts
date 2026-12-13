import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// self-contained widget bundles -> served as ui:// resources. CSP blocks remote; no external CDN.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "widgets/dist",
    rollupOptions: {
      input: { "stock-table": "widgets/StockTable.tsx", "reorder-form": "widgets/ReorderForm.tsx", "purchase-order-card": "widgets/PurchaseOrderCard.tsx", "inventory-kpi": "widgets/InventoryKpi.tsx" },
      output: { inlineDynamicImports: false },
    },
  },
});
