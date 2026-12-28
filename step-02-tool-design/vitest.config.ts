import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Test-only: current test workerd supports through 2026-08-22.
        // Does not change production compatibility_date in wrangler.jsonc.
        compatibilityDate: "2026-08-22",
      },
    }),
  ],
});
