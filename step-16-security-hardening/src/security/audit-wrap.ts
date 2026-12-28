import type { McpServer } from "@modelcontextprotocol/server";
import { isInputRequiredResult } from "@modelcontextprotocol/server";
import { actorFromContext } from "./actor.js";
import { recordAudit, summarizeArgs, type AuditResult, type AuditSink } from "./audit.js";

// Step 16: append-only audit EVERY tool call (user, tool, time, result; redacted; no secrets). Wraps registerTool.
export function applyAuditWrapper(server: McpServer, sink: AuditSink | null | undefined): McpServer {
  if (!sink) return server;
  const orig = server.registerTool.bind(server) as (name: string, config: unknown, handler: unknown) => unknown;
  (server as { registerTool: unknown }).registerTool = ((name: string, config: unknown, handler: (args: unknown, ctx: unknown) => unknown) => {
    const wrapped = async (args: unknown, ctx: unknown) => {
      const actor = actorFromContext(ctx as never);
      const base = { orgId: actor.orgId, userId: actor.userId, authenticated: actor.authenticated, actorKind: "user" as const, clientId: actor.clientId, tool: name, argsSummary: summarizeArgs(args) };
      try {
        const result = await handler(args, ctx);
        await safeAudit(sink, { ...base, result: classify(result) });
        return result;
      } catch (err) {
        await safeAudit(sink, { ...base, result: "error", reason: err instanceof Error ? err.name : "error" });
        throw err;
      }
    };
    return orig(name, config, wrapped);
  }) as unknown as typeof server.registerTool;
  return server;
}

function classify(result: unknown): AuditResult {
  if (isInputRequiredResult(result)) return "input_required";
  if (result !== null && typeof result === "object" && (result as { isError?: boolean }).isError === true) return "denied";
  return "ok";
}

async function safeAudit(sink: AuditSink, event: Parameters<typeof recordAudit>[1]): Promise<void> {
  try { await recordAudit(sink, event); } catch { /* audit never breaks */ }
}
