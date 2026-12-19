import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-03",
    compatibilityDate: "2026-12-11",
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "f1befbc110e947c6a91c5d921d1667a5" })
    }
  }
});
