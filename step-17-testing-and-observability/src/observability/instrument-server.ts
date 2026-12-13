// Step 17: wrap EVERY tool handler with structured JSON logging. Patches server.registerTool once; since
// registerAppTool (ext-apps) delegates to server.registerTool, widget tools are covered too. Registered tool
// handlers keep their exact behaviour; we only measure + log. We NEVER log arguments or results (PII/secrets);
// only tool name, opaque user id, opaque org id, duration, result class, error TYPE, request id.
import type { McpServer } from "@modelcontextprotocol/server";
import { logToolCall, errorTypeOf, type ToolCallResult } from "./observability.js";

export interface InstrumentIdentity {
  /** Opaque internal user id from the verified token; never email/name. */
  userId: string;
  /** Opaque internal company id from the verified token; not secret; never from tool input. */
  orgId: string | null;
}

// Structural type matching what registerTool handlers return; we don't change it.
type ToolResult = { isError?: boolean; [key: string]: unknown };
type ToolHandler = (...args: unknown[]) => unknown;

function resultClass(result: unknown): ToolCallResult {
  if (result && typeof result === "object" && (result as ToolResult).isError === true) return "error";
  return "ok";
}

/** Wrap one tool handler with timing + structured logging. Rethrows unchanged; logs error type only. */
export function instrumentHandler(name: string, handler: ToolHandler, identity: InstrumentIdentity): ToolHandler {
  return async (...args: unknown[]) => {
    const requestId = crypto.randomUUID();
    const started = Date.now();
    try {
      const result = await handler(...args);
      logToolCall({ tool: name, userId: identity.userId, orgId: identity.orgId, requestId, durationMs: Date.now() - started, result: resultClass(result), errorType: null });
      return result;
    } catch (err) {
      // input-validation rejections + thrown errors: log type only, rethrow unchanged
      const rejected = isSchemaRejection(err);
      logToolCall({ tool: name, userId: identity.userId, orgId: identity.orgId, requestId, durationMs: Date.now() - started, result: rejected ? "rejected" : "error", errorType: errorTypeOf(err) });
      throw err;
    }
  };
}

function isSchemaRejection(err: unknown): boolean {
  const name = errorTypeOf(err);
  return name === "ZodError" || name === "InvalidParams" || name === "McpError" || /invalid.*param/i.test(name);
}

/**
 * Patch `server.registerTool` so every subsequently registered tool is instrumented. Idempotent per server.
 * Must be called BEFORE registering tools. Returns the same server.
 */
export function instrumentServer(server: McpServer, identity: InstrumentIdentity): McpServer {
  const s = server as unknown as { registerTool: (name: string, def: unknown, handler: ToolHandler) => unknown; __instrumented?: boolean };
  if (s.__instrumented) return server;
  const original = s.registerTool.bind(server);
  s.registerTool = (name: string, def: unknown, handler: ToolHandler) => original(name, def, instrumentHandler(name, handler, identity));
  s.__instrumented = true;
  return server;
}
