import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // `cloudflare:workers` exists only in the Workers runtime; the stub lets Node tests
    // import modules that extend DurableObject for their pure helpers.
    alias: {
      "cloudflare:workers": fileURLToPath(new URL("./test/stubs/cloudflare-workers.ts", import.meta.url)),
      "cloudflare:workflows": fileURLToPath(new URL("./test/stubs/cloudflare-workflows.ts", import.meta.url)),
    },
  },
  test: {
    include: ["test/**/*.node.test.ts"],
    environment: "node",
    setupFiles: [],
    globalSetup: ["test/global-setup.ts"],
    testTimeout: 30_000,
    fileParallelism: false, // shared throwaway DB; run files sequentially
  },
});
