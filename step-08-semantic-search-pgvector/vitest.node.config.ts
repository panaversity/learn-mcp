import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.node.test.ts"],
    environment: "node",
    setupFiles: ["test/setup-node.ts"],
    globalSetup: ["test/global-setup.ts"],
    testTimeout: 30_000,
    fileParallelism: false, // shared throwaway DB; run files sequentially
  },
});
