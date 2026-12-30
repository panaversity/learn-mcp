import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
    worker: {
        name: "learn-mcp-step-04",
        compatibilityDate: "2026-12-24",
        entrypoint,
        env: {
            BETTER_AUTH_SECRET: bindings.secret(),
            MIGRATION_SECRET: bindings.secret(),

            NOTES: bindings.kv({
                // Dedicated KV namespace for Step 04 notes.
                id: "2245f22b84e14c52827832b7a6418f99",
            }),

            DB: bindings.d1({
                // Dedicated D1 database for Better Auth.
                id: "9180b9e6-f6a0-436c-8de7-6b1729bb509e",
                name: "learn-mcp-step-04-auth",
            }),
        },
    },
});
