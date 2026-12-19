import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-04",
    compatibilityDate: "2026-12-11",
    entrypoint: "src/index.ts",
    env: {
      NOTES: bindings.kv({ id: "d1ae87bb99224d6488069987ee10a440" }),
      AUTH_DB: bindings.d1({
        id: "bdcc3af6-bee0-435c-9566-9e8266684f7d",
        name: "learn-mcp-step-04-auth"
      }),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret()
    }
  }
});
