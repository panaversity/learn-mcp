import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig } from "cf/config";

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
    name: "learn-mcp-step-06",
    compatibilityDate: "2026-12-12",
    entrypoint: "src/index.ts",
    env: {
      AUTH_DB: bindings.d1({
        id: "7cc1324c-e394-4f22-8772-3a4fd08bc6bf",
        name: "learn-mcp-step-06-auth"
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: readDevVar("HYPERDRIVE_ID") || "590f6f8b709543678b378a635c2db682",
        dev: {
          connectionString:
            readDevVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE") ||
            "postgresql://stockroom_connector:local@localhost:5432/neondb"
        }
      }),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret()
    }
  }
});
