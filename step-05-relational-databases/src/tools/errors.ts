import type { CallToolResult } from "@modelcontextprotocol/server";

/**
 * A tool error the model can act on. `isError: true` tells the model the call
 * failed (it is a normal result, not a protocol error), and the text says what
 * went wrong and what to do next.
 */
export function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/**
 * Wraps a tool handler so an unexpected failure (the database unreachable,
 * a query timing out) becomes a clear, retryable tool error instead of a thrown exception.
 * Without this, the SDK would pass the raw exception text to the model, which
 * leaks internal details and gives it no next step. The real error goes to the
 * Worker's logs (observability is on in wrangler.jsonc) for you to debug.
 */
export function withErrorHandling<Args>(
  toolName: string,
  handler: (args: Args) => Promise<CallToolResult>,
): (args: Args) => Promise<CallToolResult> {
  return async (args) => {
    try {
      return await handler(args);
    } catch (error) {
      console.error(JSON.stringify({ tool: toolName, error: String(error) }));
      return toolError(
        `${toolName} failed because the sales database had a temporary problem. These tools only read, so nothing was changed. Try the same call again in a few seconds; if it keeps failing, tell the user the sales database is unavailable right now.`,
      );
    }
  };
}
