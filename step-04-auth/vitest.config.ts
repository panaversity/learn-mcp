import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defaultExclude, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" }, miniflare: { compatibilityDate: "2026-08-22", bindings: { BETTER_AUTH_URL: "http://localhost:8787", BETTER_AUTH_SECRET: "test-secret-only-for-vitest-0123456789abcdef" } } })],
  test: {
    testTimeout: 15_000,
    setupFiles: ["./test/apply-migrations.ts"],
    // Node-only tests (*.node.test.ts) run under vitest.node.config.ts (node pool), NOT the Cloudflare worker pool;
    // saved evidence is not a test suite. `npm test` = cloudflare pool; `npm run test:node` = node pool.
    exclude: [...defaultExclude, "test/**/*.node.test.ts", "evidence/**"],
  },
});
