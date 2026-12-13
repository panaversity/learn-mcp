import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Node-pool can't resolve `cloudflare:workers`; alias a no-op stub for pure-logic tests (DO tests run in workers pool).
  resolve: { alias: { "cloudflare:workers": fileURLToPath(new URL("./test/stubs/cloudflare-workers.mjs", import.meta.url)) } },
  test: {
    include: ["test/**/*.node.test.ts"],
    environment: "node",
    setupFiles: [],
    globalSetup: ["test/global-setup.ts"],
    testTimeout: 30_000,
    fileParallelism: false, // shared throwaway DB; run files sequentially
  },
});
