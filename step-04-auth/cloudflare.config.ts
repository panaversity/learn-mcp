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
                id: "56fae813d612475fb6d87b010b87b754",
            }),

            DB: bindings.d1({
                // Dedicated D1 database for Better Auth.
                id: "db255001-f43f-4ce1-a32d-0aa861e794cd",
                name: "learn-mcp-step-04-auth",
                dev: { remote: true },
            }),
        },
    },
});
