import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-05",
    compatibilityDate: "2026-12-11",
    entrypoint: "src/index.ts",
    env: {
      AUTH_DB: bindings.d1({
        id: "c6097ff7-7827-4130-9552-ca659cd1d40c",
        name: "learn-mcp-step-05-auth"
      }),
      DATABASE_URL: bindings.secret(),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret()
    }
  }
});
