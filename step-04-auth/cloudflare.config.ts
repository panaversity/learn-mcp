import type { CloudflareConfig } from "cf/config";
import * as entrypoint from "./src/index" with { type: "cf-worker" };

export default {
  worker: {
    name: "learn-mcp-step-04",
    compatibilityDate: "2026-12-15",
    compatibilityFlags: ["global_fetch_strictly_public"],
    observability: {
      enabled: true
    },
    entrypoint,
    env: {
      NOTES: { type: "kv", id: "29a7cb9afcb94aaab06572b91973417c" },
      AUTH_DB: { type: "d1", id: "676c211f-e1b9-4b32-a520-c108dfa85e96", name: "learn-mcp-step-04-auth" },
      OAUTH_KV: { type: "kv", id: "29a7cb9afcb94aaab06572b91973417c" }, // Reusing NOTES KV for OAuth state (in production, use separate KV)
      OAUTH_CLIENT_SECRET: { type: "secret" },
    },
  }
} satisfies CloudflareConfig;