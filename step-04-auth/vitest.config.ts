import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
        plugins: [
                cloudflareTest({
                        config: true,
                        remoteBindings: false,
                        miniflare: {
                                bindings: {
                                        BETTER_AUTH_SECRET:
                                                "local-vitest-only-secret-do-not-use-in-production-2026",
                                        MIGRATION_SECRET:
                                                "local-vitest-only-migration-secret-2026",
                                },
                        },
                }),
        ],
        test: {
                include: ["test/**/*.test.ts"],
        },
});
