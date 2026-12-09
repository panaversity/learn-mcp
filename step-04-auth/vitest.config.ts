import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Read the D1 migrations here (in Node), so test/apply-migrations.ts can apply
// them inside the Workers runtime before the tests run. The tests then use the
// exact same auth tables as production.
const migrations = await readD1Migrations("./migrations");

// Run the tests inside the real Workers runtime (workerd), using the same
// wrangler.jsonc (and so the same compatibility date) as `wrangler dev` and
// `wrangler deploy`.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Fixed test values, so the tests never depend on your own .dev.vars.
          BETTER_AUTH_URL: "http://localhost:8787",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // From step 4 the Worker bundles Better Auth, so the first request in each
    // test file waits about 3 seconds while the Worker starts. That is close to
    // Vitest's 5-second default, so allow more room for that cold start.
    testTimeout: 15_000,
  },
});
