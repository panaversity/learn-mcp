import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, exports, triggers } from "cf/config";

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
    name: "learn-mcp-step-17",
    compatibilityDate: "2026-12-15",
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
      SalesReportWorkflow: exports.workflow({
        name: "learn-mcp-step-17-sales-report"
      })
    },
    env: {
      AUTH_DB: bindings.d1({
        id: readDevVar("D1_AUTH_DB_ID") || "REPLACE_WITH_STEP_12_D1_ID",
        name: "learn-mcp-step-12-auth"
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: readDevVar("HYPERDRIVE_ID") || "REPLACE_WITH_STEP_12_SHARED_HYPERDRIVE_ID",
        dev: {
          connectionString:
            readDevVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE") ||
            "postgresql://stockroom_connector:local@localhost:5432/neondb"
        }
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: readDevVar("HYPERDRIVE_ENTERPRISE_ID") || "REPLACE_WITH_STEP_12_ENTERPRISE_HYPERDRIVE_ID",
        dev: {
          connectionString:
            readDevVar("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE") ||
            "postgresql://stockroom_connector:local@localhost:5432/neondb_enterprise"
        }
      }),
      SETTINGS_KV: bindings.kv({
        id: readDevVar("SETTINGS_KV_ID") || "replace-with-step-17-kv-id"
      }),
      USER_STATE: bindings.durableObject({
        worker: "learn-mcp-step-17",
        exportName: "UserState"
      }),
      AI: bindings.ai({
      }
    ),
      ORDER_IMPORTS_QUEUE: bindings.queue({
        name: "learn-mcp-step-17-order-imports"
      }),
      EVENTS_QUEUE: bindings.queue({
        name: "learn-mcp-step-17-events"
      }),
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: "learn-mcp-step-17-sales-report",
        worker: "learn-mcp-step-17",
        exportName: "SalesReportWorkflow"
      }),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      CONFIRMATION_SECRET: bindings.secret()
    },
    triggers: [
      triggers.queue({
        name: "learn-mcp-step-17-order-imports",
        deadLetterQueue: "learn-mcp-step-17-order-imports-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        retryDelay: 30
      }),
      // The dead-letter queue gets its own consumer, so imports whose messages
      // ran out of retries are closed out (unconsumed messages would just
      // expire after four days).
      triggers.queue({
        name: "learn-mcp-step-17-order-imports-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5
      }),
      // Event fan-out: one message per committed outbox row. A slow or failing
      // subscriber costs a retry, never the tool call that created the event.
      triggers.queue({
        name: "learn-mcp-step-17-events",
        deadLetterQueue: "learn-mcp-step-17-events-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        retryDelay: 30
      }),
      triggers.queue({
        name: "learn-mcp-step-17-events-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5
      })
    ]
  }
});
