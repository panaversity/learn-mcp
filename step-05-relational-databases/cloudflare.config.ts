import type { CloudflareConfig } from "cf/config";
import * as entrypoint from "./src/index" with { type: "cf-worker" };

export default {
  worker: {
    name: "learn-mcp-step-05",
    compatibilityDate: "2026-12-15",
    compatibilityFlags: ["global_fetch_strictly_public"],
    observability: {
      enabled: true
    },
    entrypoint,
    env: {
      NOTES: { type: "kv", id: "5efe4732e84145d28330406608c46664" },
      AUTH_DB: { type: "d1", id: "a328acaa-279b-41f0-aeb6-8e5545aad8d5", name: "learn-mcp-step-05-auth" },
      OAUTH_KV: { type: "kv", id: "5efe4732e84145d28330406608c46664" }, // Reusing NOTES KV for OAuth state (in production, use separate KV)
      OAUTH_CLIENT_SECRET: { type: "secret" },
    },
  }
} satisfies CloudflareConfig;