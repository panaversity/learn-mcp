import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, exports } from "cf/config";

function readDevVar(name: string): string | undefined {
  const fromEnv = process.env[name]?.trim();
  if (fromEnv) return fromEnv;
  if (!existsSync(".dev.vars")) return undefined;
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq).trim() === name) {
      const value = trimmed.slice(eq + 1).trim();
      return value || undefined;
    }
  }
  return undefined;
}

export default defineConfig({
  worker: {
    name: "learn-mcp-step-11",
    compatibilityDate: "2026-12-15",
    entrypoint: "src/index.ts",
    exports: {
      default: exports.worker(),
      UserState: exports.durableObject({ storage: "sqlite" })
    },
    env: {
      AUTH_DB: bindings.d1({
        id: readDevVar("D1_AUTH_DB_ID") || "REPLACE_WITH_STEP_11_D1_ID",
        name: "learn-mcp-step-11-auth"
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: readDevVar("HYPERDRIVE_ID") || "REPLACE_WITH_STEP_11_SHARED_HYPERDRIVE_ID",
        dev: {
          connectionString:
            readDevVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE") ||
            "postgresql://stockroom_connector:local@localhost:5432/neondb"
        }
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: readDevVar("HYPERDRIVE_ENTERPRISE_ID") || "REPLACE_WITH_STEP_11_ENTERPRISE_HYPERDRIVE_ID",
        dev: {
          connectionString:
            readDevVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE") ||
            "postgresql://stockroom_connector:local@localhost:5432/neondb_enterprise"
        }
      }),
      SETTINGS_KV: bindings.kv({
        id: readDevVar("SETTINGS_KV_ID") || "replace-with-step-11-kv-id"
      }),
      USER_STATE: bindings.durableObject({
        worker: "learn-mcp-step-11",
        exportName: "UserState"
      }),
      AI: bindings.ai({
      }
    ),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret()
    }
  }
});
