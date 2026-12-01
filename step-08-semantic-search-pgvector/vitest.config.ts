import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Runs the tests inside the real Workers runtime (workerd) and loads the Worker
// from wrangler.jsonc, so each test talks to our own /mcp endpoint over HTTP.
//
// The bindings below replace the deployment's own values: tests never use the
// real auth secret, never use the real hostname, and never open a database
// connection (the tools' database is stubbed in the test files).
const FAKE_POSTGRES = "postgresql://test:test@localhost:5432/test";

// Wrangler resolves a local Hyperdrive binding from this variable before the
// miniflare options below are merged, so it has to exist at config load.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??= FAKE_POSTGRES;

export default defineConfig({
  test: {
    // Each test file runs in its own Worker with its own empty D1 database.
    setupFiles: ["./test/setup.ts"],
    // The Worker builds a fresh Better Auth instance for every request (see
    // src/auth.ts), and its first init in a test Worker costs several seconds
    // under workerd (local D1 plus the signing key). Test files run in parallel,
    // so the default 5 seconds is far too short.
    testTimeout: 60_000,
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The AI binding cannot run inside workerd, and the plugin would otherwise
      // open a remote proxy session (which needs a Cloudflare login). The tests
      // use the deterministic embedder, so the real binding is not needed here.
      remoteBindings: false,
      miniflare: {
        // A local Hyperdrive binding has to exist for the Worker to build; the
        // tests never use it, because they pass a stub Database to the server.
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-do-not-use-anywhere-else-0123456789",
          BETTER_AUTH_URL: "http://localhost:8787",
          CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: FAKE_POSTGRES,
          // The deterministic embedder: no network, same vector every run.
          EMBEDDER: "test",
        },
      },
    }),
  ],
});
