import { tracing } from "cloudflare:workers";
import type { AuditOutcome } from "./audit";

/**
 * One JSON line per tools/call: who, which tool, how long and how it ended.
 * Deliberately no arguments, no result text, no email and no token: the same
 * rule as the audit table, so a log line can never hold a secret or full
 * personal data. Search Workers Logs for `event:tool_call` (see
 * OBSERVABILITY.md).
 */
export function logToolCall(entry: {
  tool: string;
  orgId: string;
  userId: string;
  durationMs: number;
  result: AuditOutcome;
}): void {
  console.log(JSON.stringify({
    event: "tool_call",
    tool: entry.tool,
    orgId: entry.orgId,
    userId: entry.userId,
    durationMs: Math.max(0, Math.round(entry.durationMs)),
    result: entry.result,
    // The outcome class is the error type; ok calls have none.
    errorType: entry.result === "ok" ? null : entry.result
  }));
}

/**
 * Run one operation inside a custom span. In the Workers runtime the span
 * appears under the request's trace and shows its duration, attributes and any
 * exception. Outside a traced request (tests, local dev) the same code runs as
 * a no-op wrapper, so callers never need to check.
 */
export function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean | undefined>,
  operation: () => Promise<T>
): Promise<T> {
  return tracing.startActiveSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      const value = await operation();
      span.setStatus({ code: "ok" });
      return value;
    } catch (error) {
      span.recordException(
        error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) }
      );
      span.setStatus({ code: "error" });
      throw error;
    }
  });
}
