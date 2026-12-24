import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
        worker: {
                name: "learn-mcp-step-02",
                compatibilityDate: "2026-12-24",
                entrypoint,
                env: {
                        NOTES: bindings.kv({
                                id: "19c80002c52c47c48af79b1834fa1d59",
                        }),
                },
        },
});
