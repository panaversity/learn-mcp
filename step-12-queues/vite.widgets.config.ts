import { resolve } from "node:path";
import { defineConfig } from "vite";

// One widget at a time (see scripts/build-widgets.ts), so each bundle is
// self-contained: no shared chunks the iframe would have to fetch separately.
export default defineConfig({
  root: resolve(import.meta.dirname, "widgets"),
  // Relative asset paths, so the inliner can resolve them from each widget's HTML.
  base: "./",
  esbuild: { jsx: "automatic" },
  build: {
    outDir: resolve(import.meta.dirname, "widgets-dist"),
    emptyOutDir: true,
    // Keep images and fonts inside the bundle: the iframe may not fetch outside origins.
    assetsInlineLimit: 100_000_000,
    modulePreload: false
  }
});
