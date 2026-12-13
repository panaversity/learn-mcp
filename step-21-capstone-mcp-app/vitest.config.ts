import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Cloudflare-runtime tests (Workers pool). Real-Postgres `*.node.test.ts` run separately (vitest.node.config.ts).
// Miniflare needs SOME local Hyperdrive connection string to construct the binding; tests don't touch the DB here.
// Not a secret; nothing is committed; production uses a real Hyperdrive config + no connection string in wrangler.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??=
  "postgresql://stockroom_connector:test@127.0.0.1:5432/neondb";

// Read D1 migrations HERE, in Node, and pass them into the Workers-runtime setup as a text binding.
// Importing @cloudflare/vitest-plugin inside the runner worker would pull Miniflare (a Node-only package)
// into workerd's module fallback, which fails on some hosts (Windows) before any test runs.
const d1Migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({ remoteBindings: false,
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        compatibilityDate: "2026-08-22",
        bindings: {
          BETTER_AUTH_URL: "http://localhost:8787",
          BETTER_AUTH_SECRET: "test-secret-only-for-vitest-0123456789abcdef",
          TEST_D1_MIGRATIONS: JSON.stringify(d1Migrations),
        },
      },
    }),
  ],
  test: {
    testTimeout: 15_000,
    setupFiles: ["./test/apply-migrations.ts"],
    exclude: ["**/node_modules/**", "test/**/*.node.test.ts", "test/user-state.workers.test.ts"], // Node tests use vitest.node.config.ts; the capstone does not select the inherited Durable Object extra
  },
});
