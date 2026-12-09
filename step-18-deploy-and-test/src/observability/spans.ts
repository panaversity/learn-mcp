import { tracing } from "cloudflare:workers";

/**
 * Step 17: custom spans (Workers traces, OBSERVABILITY.md).
 *
 * Cloudflare traces fetch, KV, D1, Durable Object and queue-send calls by
 * itself, but not a Neon transaction through Hyperdrive, a Workflow call or
 * which MCP tool a request ran. This wraps one piece of work in a named span,
 * so a trace shows "tool list_orders > db.transaction" with how long each took.
 *
 * Attributes are ids and fixed words only (tool name, company id, request id,
 * row counts), never arguments, rows, names, emails or secrets: a trace is
 * kept for seven days and anyone with dashboard access can read it.
 *
 * With tracing off (tests, `wrangler dev`, or a request not sampled) the work
 * still runs and nothing is recorded.
 */
export type SpanAttributes = Record<string, string | number | boolean | undefined>;

export function withSpan<T>(name: string, attributes: SpanAttributes, work: () => Promise<T>): Promise<T> {
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      return await work();
    } catch (error) {
      // The class name only: an error's message can quote data (see src/security/redact.ts).
      span.setAttribute("error.type", error instanceof Error ? error.name : "unknown");
      span.setStatus({ code: "error" });
      throw error;
    }
  });
}
