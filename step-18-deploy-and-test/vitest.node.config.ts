import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "cloudflare:workers": "./test/cloudflare-workers-shim.ts" } },
  test: {
    include: ["test/**/*.node.test.ts"],
    environment: "node",
    setupFiles: [],
    globalSetup: ["test/global-setup.ts"],
    testTimeout: 30_000,
    fileParallelism: false, // shared throwaway DB; run files sequentially
  },
});
