import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
        worker: {
                name: "learn-mcp-step-03",
                compatibilityDate: "2026-12-24",
                entrypoint,
                env: {
                        NOTES: bindings.kv({
                                // TODO: Replace with the ID of the new learn-mcp-step-03-notes KV namespace.
                                id: "1ea764b2743044d0a0d8d3b5efc14c35",
                        }),
                },
        },
});
