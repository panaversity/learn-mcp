import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Cloudflare-runtime tests (Workers pool). Real-Postgres `*.node.test.ts` run separately (vitest.node.config.ts).
// Miniflare needs SOME local Hyperdrive connection string to construct the binding; tests don't touch the DB here.
// Not a secret; nothing is committed; production uses a real Hyperdrive config + no connection string in wrangler.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??=
  "postgresql://stockroom_connector:test@127.0.0.1:5432/neondb";

export default defineConfig({
  plugins: [
    cloudflareTest({ remoteBindings: false,
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        compatibilityDate: "2026-08-22",
        bindings: { BETTER_AUTH_URL: "http://localhost:8787", BETTER_AUTH_SECRET: "test-secret-only-for-vitest-0123456789abcdef" },
      },
    }),
  ],
  test: {
    testTimeout: 15_000,
    setupFiles: ["./test/apply-migrations.ts"],
    exclude: ["**/node_modules/**", "test/**/*.node.test.ts"], // node tests use vitest.node.config.ts
    // Keep undici external: Vite's CJS->ESM shim can otherwise transform its Node-only mock formatter
    // and fail with "Cannot destructure property 'Console'". Node's own require handles node:console.
    server: { deps: { external: ["undici"] } },
  },
});
