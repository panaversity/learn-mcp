import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defaultExclude, defineConfig } from "vitest/config";

// Read migration SQL on the Node side. Pass it to workerd as a test-only binding;
// `@cloudflare/vitest-plugin` is NOT imported inside the workerd setup file.
const TEST_MIGRATIONS = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" }, miniflare: { compatibilityDate: "2026-08-22", bindings: { BETTER_AUTH_URL: "http://localhost:8787", BETTER_AUTH_SECRET: "test-secret-only-for-vitest-0123456789abcdef", TEST_MIGRATIONS } } })],
  test: {
    testTimeout: 15_000,
    setupFiles: ["./test/apply-migrations.ts"],
    // Node-only tests (*.node.test.ts) run under vitest.node.config.ts (node pool), NOT the Cloudflare worker pool;
    // saved evidence is not a test suite. `npm test` = cloudflare pool; `npm run test:node` = node pool.
    exclude: [...defaultExclude, "test/**/*.node.test.ts", "evidence/**"],
  },
});
