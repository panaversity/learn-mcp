import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    compatibilityDate: "2026-12-11",
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "f7f83365eb4c4b77b33c6e7e21a143b8" })
    }
  }
});
