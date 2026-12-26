import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Runs the tests inside the Workers runtime, using the same wrangler config as the deployed Worker.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  // The first request starts the Worker, which can take several seconds on a slower computer.
  test: { include: ["test/**/*.test.ts"], testTimeout: 30000, hookTimeout: 30000 },
});