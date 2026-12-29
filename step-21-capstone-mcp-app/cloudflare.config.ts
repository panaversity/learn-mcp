import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, exports, triggers } from "cf/config";

type DeployMode = "development" | "staging" | "production";

interface ModeSettings {
  /** Appended to the Worker name. Empty in development. */
  suffix: string;
  /** Custom domains this environment serves. Empty until a zone exists. */
  domains: string[];
}

// One entry per environment. A mode with a different suffix deploys a separate
// Worker, so each environment has its own D1, KV and Durable Object namespace.
const MODES: Record<DeployMode, ModeSettings> = {
  development: { suffix: "", domains: [] },
  staging: { suffix: "-staging", domains: [] },
  production: { suffix: "-production", domains: [] }
};

function modeFrom(value: string | undefined): DeployMode {
  return value === "staging" || value === "production" ? value : "development";
}

/**
 * Reads one value from .dev.vars.<mode>, or .dev.vars for development.
 * A mode never falls back to another mode's file, so staging cannot quietly
 * use the development database.
 */
function readDevVar(name: string, mode: DeployMode): string | undefined {
  const fromEnv = process.env[name]?.trim();
  if (fromEnv) return fromEnv;
  const file = mode === "development" ? ".dev.vars" : `.dev.vars.${mode}`;
  if (!existsSync(file)) return undefined;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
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

export default defineConfig(({ mode }) => {
  const deployMode = modeFrom(mode);
  const settings = MODES[deployMode];
  const workerName = `learn-mcp-step-21${settings.suffix}`;

  return {
    worker: {
      name: workerName,
      compatibilityDate: "2026-12-23",
      domains: settings.domains,
      workersDev: settings.domains.length === 0,
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true },
        traces: { enabled: true }
      },
      entrypoint: "src/index.ts",
      exports: {
        default: exports.worker(),
        UserState: exports.durableObject({ storage: "sqlite" }),
        OrgBilling: exports.durableObject({ storage: "sqlite" }),
        PoWorkflow: exports.workflow({ name: `${workerName}-po-approval` }),
        ValuationWorkflow: exports.workflow({ name: `${workerName}-valuation` })
      },
      env: {
        AUTH_DB: bindings.d1({
          id: readDevVar("D1_AUTH_DB_ID", deployMode) || "REPLACE_WITH_D1_ID",
          name: `${workerName}-auth`
        }),
        HYPERDRIVE: bindings.hyperdrive({
          id: readDevVar("HYPERDRIVE_ID", deployMode) || "REPLACE_WITH_HYPERDRIVE_ID",
          dev: {
            connectionString:
              readDevVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE", deployMode) ||
              "postgresql://stockroom_connector:local@localhost:5432/neondb"
          }
        }),
        SETTINGS_KV: bindings.kv({
          id: readDevVar("SETTINGS_KV_ID", deployMode) || "REPLACE_WITH_SETTINGS_KV_ID"
        }),
        USER_STATE: bindings.durableObject({
          worker: workerName,
          exportName: "UserState"
        }),
        ORG_BILLING: bindings.durableObject({ worker: workerName, exportName: "OrgBilling" }),
        IMPORTS_QUEUE: bindings.queue({ name: `${workerName}-imports` }),
        EVENTS_QUEUE: bindings.queue({ name: `${workerName}-events` }),
        PO_APPROVAL_WORKFLOW: bindings.workflow({ name: `${workerName}-po-approval`, worker: workerName, exportName: "PoWorkflow" }),
        VALUATION_WORKFLOW: bindings.workflow({ name: `${workerName}-valuation`, worker: workerName, exportName: "ValuationWorkflow" }),
        AI: bindings.ai({}),
        BETTER_AUTH_URL: bindings.secret(),
        BETTER_AUTH_SECRET: bindings.secret(),
        CONFIRMATION_SECRET: bindings.secret(),
        STRIPE_SECRET_KEY: bindings.secret(),
        STRIPE_WEBHOOK_SECRET: bindings.secret(),
        STRIPE_PRICE_PRO: bindings.secret(),
        STRIPE_PRICE_TEAM: bindings.secret()
      },
      triggers: [
        triggers.queue({ name: `${workerName}-imports`, maxBatchSize: 10, maxBatchTimeout: 5, maxRetries: 3, retryDelay: 30 }),
        triggers.queue({ name: `${workerName}-events`, maxBatchSize: 10, maxBatchTimeout: 5, maxRetries: 3, retryDelay: 30 })
      ]
    }
  };
});
