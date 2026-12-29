import type { CloudflareConfig } from "cf/config";
import * as entrypoint from "./src/index" with { type: "cf-worker" };

export default {
  worker: {
    name: "learn-mcp-step-07",
    compatibilityDate: "2026-12-24",
    compatibilityFlags: ["global_fetch_strictly_public"],
    observability: {
      enabled: true
    },
    entrypoint,
    env: {
      // Workers KV namespace for notes (per-company, org-prefixed keys)
      // Reuse step-07's existing KV namespace (no new resources created)
      NOTES: { type: "kv", id: "2a6fd74d356f48e997bd3b314de636f4" },
      OAUTH_KV: { type: "kv", id: "2a6fd74d356f48e997bd3b314de636f4" }, // reuse NOTES KV for OAuth state
      // D1 database for auth data only
      // Reuse step-07's existing D1 database (no new D1 database created)
      AUTH_DB: { type: "d1", id: "7969cad0-1374-4960-ad3f-0cb532c94f1a", name: "learn-mcp-step-07-auth" },
      OAUTH_CLIENT_SECRET: { type: "secret" },
      // Hyperdrive for Neon production branch (query caching off)
      // Reuse step-07's existing Hyperdrive config (no new resources created)
      HYPERDRIVE: {
        type: "hyperdrive",
        id: "54137ac42675469a8fecf769fc12ca88",
        dev: {
          connectionString:
            process.env.NEON_DB_URL ||
            "postgresql://placeholder:placeholder@localhost:5432/postgres",
        },
      },
      // Enterprise Hyperdrive for BigBox dedicated DB (cache disabled)
      HYPERDRIVE_BIGBOX: {
        type: "hyperdrive",
        id: "a428ad78234c49a59b3790a1470cdbe1",
        dev: {
          connectionString:
            process.env.HYPERDRIVE_BIGBOX_CONNECTION_STRING ||
            "postgresql://placeholder:placeholder@localhost:5432/postgres",
        },
      },
      // Neon dev-branch connection string (local dev only, set via secret)
      NEON_DB_URL: { type: "secret" },
    },
  }
} satisfies CloudflareConfig;
