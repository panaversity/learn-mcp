import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The Neon tests use your dev branch, from .env (see .env.example):
//   * the HYPERDRIVE binding connects as stockroom_app, exactly like the Worker;
//   * TEST_OWNER_DATABASE_URL (the owner role) is only for the tests' own
//     setup and cleanup, such as copying demo rows into a test company.
// Without .env (a fresh clone) the Neon tests are skipped, and the binding gets
// an address that is never used, because the binding itself must exist.
// (A HYPERDRIVE string already set in your shell is replaced here, so the
// tests always use the dev branch from .env.)
const dotEnv = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
const appUrl = dotEnv.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
const ownerUrl = dotEnv.DATABASE_URL;
const neonReady = Boolean(appUrl && ownerUrl);
// Step 7: the dedicated (enterprise) tenant database, if you have set it up.
// Its tests are skipped without it.
const enterpriseAppUrl = dotEnv.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE;
const enterpriseOwnerUrl = dotEnv.ENTERPRISE_DATABASE_URL;
const enterpriseReady = neonReady && Boolean(enterpriseAppUrl && enterpriseOwnerUrl);

// The plugin reads the local Hyperdrive string from the environment, as
// `wrangler dev` does (it doesn't read .env itself), and refuses to start without one.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = neonReady
  ? appUrl
  : "postgresql://unused:unused@127.0.0.1:1/unused";
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = enterpriseReady
  ? enterpriseAppUrl
  : "postgresql://unused:unused@127.0.0.1:1/unused";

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
      // Step 8: no remote bindings in tests. The AI binding would otherwise connect
      // to Cloudflare (and need a sign-in, which CI has not); the tests use the
      // test embedder (EMBEDDINGS: "test") and never call Workers AI.
      remoteBindings: false,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Fixed test values, so the tests never depend on your own .dev.vars.
          BETTER_AUTH_URL: "http://localhost:8787",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          // Step 16: the key that seals confirmations (src/security/confirmations.ts).
          CONFIRM_STATE_KEY: "test-only-confirmation-key-0123456789-abcdefghij",
          TEST_OWNER_DATABASE_URL: neonReady ? ownerUrl! : "",
          TEST_ENTERPRISE_OWNER_DATABASE_URL: enterpriseReady ? enterpriseOwnerUrl! : "",
          // Step 8: the deterministic test embedder, so tests never call Workers AI.
          EMBEDDINGS: "test",
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // From step 4 the Worker bundles Better Auth, so the first request in each
    // test file waits about 3 seconds while the Worker starts. That is close to
    // Vitest's 5-second default, so allow more room for that cold start.
    // Step 17: a full run sends hundreds of queries to the shared Neon dev
    // branch at once, so the slowest tests (the report Workflow, imports) can
    // pass 15 seconds while each passes alone. Give them room, so a red run
    // means a real failure, not a slow network.
    hookTimeout: 45_000,
    testTimeout: 45_000,
  },
});
