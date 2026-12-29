import type { CloudflareConfig } from "cf/config";
import * as entrypoint from "./src/index" with { type: "cf-worker" };

export default {
  worker: {
    name: "learn-mcp-step-06",
    compatibilityDate: "2026-12-24",
    compatibilityFlags: ["global_fetch_strictly_public"],
    observability: {
      enabled: true
    },
    entrypoint,
    env: {
      // Workers KV namespace for notes (per-company, org-prefixed keys)
      // Create: npx cf kv namespaces create learn-mcp-step-06
      NOTES: { type: "kv", id: "ab3931f1c9d340e2b6f91d3b56fc6ff3" },
      OAUTH_KV: { type: "kv", id: "ab3931f1c9d340e2b6f91d3b56fc6ff3" }, // reuse NOTES KV for OAuth state
      // D1 database for auth data only
      AUTH_DB: { type: "d1", id: "6eeaac88-4f5d-4a9c-ad2e-9953e0ffb9ed", name: "learn-mcp-step-06-auth" },
      OAUTH_CLIENT_SECRET: { type: "secret" },
      // Hyperdrive for Neon production branch (query caching off)
      // Local dev uses NEON_DB_URL (dev branch) as the connection string;
      // a placeholder keeps the vitest pool started when no DB is configured.
      HYPERDRIVE: {
        type: "hyperdrive",
        id: "4e55bd6678c14a62ac9e06a1621c0109",
        dev: {
          connectionString:
            process.env.NEON_DB_URL ||
            "postgresql://placeholder:placeholder@localhost:5432/postgres",
        },
      },
      // Neon dev-branch connection string (local dev only, set via secret)
      NEON_DB_URL: { type: "secret" },
    },
  }
} satisfies CloudflareConfig;
