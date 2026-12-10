import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run build:widgets` runs the per-widget Vite build script so each MCP App resource is self-contained.
export default defineConfig({ root: "widgets", plugins: [react()], build: { outDir: "dist" } });
