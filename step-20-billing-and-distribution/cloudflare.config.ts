import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, exports, triggers } from "cf/config";
import { queueNames } from "./src/queue-names.ts";

type DeployMode = "development" | "staging" | "production";

interface ModeSettings {
  /** Appended to the Worker, queue and Workflow names. Empty in development. */
  suffix: string;
  /** Custom domains this environment serves. Empty until a zone exists. */
  domains: string[];
}

// One entry per environment. A mode with a different suffix deploys a separate
// Worker, so each environment has its own Durable Object namespace, queues and
// Workflow, and can never consume another environment's messages or state.
const MODES: Record<DeployMode, ModeSettings> = {
  development: { suffix: "", domains: [] },
  staging: { suffix: "-staging", domains: [] },
  production: { suffix: "-production", domains: [] }
};

// Vite defaults cf dev to "development", builds to "production" and Vitest to
// "test"; anything that is not a named environment runs as development.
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
  const workerName = `learn-mcp-step-20${settings.suffix}`;
  const queues = queueNames(settings.suffix);
  const isDevelopment = deployMode === "development";

  return {
    worker: {
      name: workerName,
      compatibilityDate: "2026-12-23",
      // Attached on deploy once a domain is added to the Cloudflare account.
      domains: settings.domains,
      // Keep the workers.dev URL as long as no custom domain is attached.
      workersDev: settings.domains.length === 0,
      // Workers Logs and traces for this Worker: where to look is in OBSERVABILITY.md.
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
        SalesReportWorkflow: exports.workflow({
          name: `${workerName}-sales-report`
        })
      },
      env: {
        // "" in development, "-staging" or "-production" elsewhere. The code
        // builds its queue names from it (src/queue-names.ts).
        DEPLOY_ENV: bindings.text(settings.suffix),
        // Enforced on real deployments; disabled in Vitest so the existing
        // suite can exercise many tools without consuming a company's quota.
        USAGE_LIMIT_ENABLED: bindings.text(mode === "test" ? "false" : "true"),
        // "standard" offers plans and checkout; "chatgpt" keeps the limits but
        // drops plan display, upgrade tools and checkout links (OpenAI 5.1).
        LISTING_MODE: bindings.text(readDevVar("LISTING_MODE", deployMode) || "standard"),
        PLANS_INFO_URL: bindings.text(readDevVar("PLANS_INFO_URL", deployMode) || ""),
        AUTH_DB: bindings.d1({
          id: readDevVar("D1_AUTH_DB_ID", deployMode) || "REPLACE_WITH_D1_ID",
          name: isDevelopment ? "learn-mcp-step-11-auth" : `${workerName}-auth`
        }),
        HYPERDRIVE: bindings.hyperdrive({
          id: readDevVar("HYPERDRIVE_ID", deployMode) || "REPLACE_WITH_SHARED_HYPERDRIVE_ID",
          dev: {
            connectionString:
              readDevVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE", deployMode) ||
              "postgresql://stockroom_connector:local@localhost:5432/neondb"
          }
        }),
        HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
          id: readDevVar("HYPERDRIVE_ENTERPRISE_ID", deployMode) || "REPLACE_WITH_ENTERPRISE_HYPERDRIVE_ID",
          dev: {
            connectionString:
              readDevVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE", deployMode) ||
              "postgresql://stockroom_connector:local@localhost:5432/neondb_enterprise"
          }
        }),
        SETTINGS_KV: bindings.kv({
          id: readDevVar("SETTINGS_KV_ID", deployMode) || "REPLACE_WITH_SETTINGS_KV_ID"
        }),
        USER_STATE: bindings.durableObject({
          worker: workerName,
          exportName: "UserState"
        }),
        ORG_BILLING: bindings.durableObject({
          worker: workerName,
          exportName: "OrgBilling"
        }),
        AI: bindings.ai({
        }
      ),
        ORDER_IMPORTS_QUEUE: bindings.queue({
          name: queues.imports
        }),
        EVENTS_QUEUE: bindings.queue({
          name: queues.events
        }),
        SALES_REPORT_WORKFLOW: bindings.workflow({
          name: `${workerName}-sales-report`,
          worker: workerName,
          exportName: "SalesReportWorkflow"
        }),
        BETTER_AUTH_URL: bindings.secret(),
        BETTER_AUTH_SECRET: bindings.secret(),
        CONFIRMATION_SECRET: bindings.secret(),
        // Stripe (test mode): the API key, the webhook signing secret and the
        // price ID of each paid plan.
        STRIPE_SECRET_KEY: bindings.secret(),
        STRIPE_WEBHOOK_SECRET: bindings.secret(),
        STRIPE_PRICE_PRO: bindings.secret(),
        STRIPE_PRICE_TEAM: bindings.secret()
      },
      triggers: [
        triggers.queue({
          name: queues.imports,
          deadLetterQueue: queues.importsDlq,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 3,
          retryDelay: 30
        }),
        // The dead-letter queue gets its own consumer, so imports whose messages
        // ran out of retries are closed out (unconsumed messages would just
        // expire after four days).
        triggers.queue({
          name: queues.importsDlq,
          maxBatchSize: 10,
          maxBatchTimeout: 5
        }),
        // Event fan-out: one message per committed outbox row. A slow or failing
        // subscriber costs a retry, never the tool call that created the event.
        triggers.queue({
          name: queues.events,
          deadLetterQueue: queues.eventsDlq,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 3,
          retryDelay: 30
        }),
        triggers.queue({
          name: queues.eventsDlq,
          maxBatchSize: 10,
          maxBatchTimeout: 5
        })
      ]
    }
  };
});
