import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Runs the tests inside the real Workers runtime (workerd) and loads the Worker
// from wrangler.jsonc, so each test talks to our own /mcp endpoint over HTTP.
//
// The two bindings below replace the deployment's own values: tests never use
// the real auth secret, and they do not depend on the deployed hostname.
export default defineConfig({
  test: {
    // Each test file runs in its own Worker with its own empty D1 database.
    setupFiles: ["./test/setup.ts"],
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-do-not-use-anywhere-else-0123456789",
          BETTER_AUTH_URL: "http://localhost:8787",
          // The tests never query Neon (they stub the database), but the
          // binding has to exist so the Worker can be built with it.
          NEON_DATABASE_URL: "postgresql://test:test@localhost:5432/test",
        },
      },
    }),
  ],
});
