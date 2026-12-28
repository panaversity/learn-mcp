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
  options: { writes?: boolean; orgId?: string } = {},
): (args: Args) => Promise<CallToolResult> {
  return async (args) => {
    try {
      return await handler(args);
    } catch (error) {
      // A problem the caller can fix (an unknown product, say): its message is meant for the model.
      if (error instanceof InputProblem) return toolError(error.message);
      // Log who, what and how it failed, never what: no rows, SQL, messages or
      // connection strings (book lesson 19.10). A Postgres error's message and
      // detail can quote row values ("Key (org_id, email)=(...) already exists"),
      // so only its five-character SQLSTATE code is kept, e.g. 42501 for a
      // refused permission or 23505 for a duplicate key.
      console.error(JSON.stringify({ event: "tool_error", tool: toolName, org_id: options.orgId, outcome: "error", code: errorCode(error) }));
      return toolError(
        options.writes
          ? // A write's transaction rolls back on any error, but if the failure hit
            // during COMMIT we can't be sure, so the model checks before retrying.
            `${toolName} failed because the sales database had a temporary problem, and most likely nothing was saved. Before trying again, check with list_orders whether it was saved, so it isn't created twice. If it keeps failing, tell the user the sales database is unavailable right now.`
          : `${toolName} failed because the sales database had a temporary problem. This tool only reads, so nothing was changed. Try the same call again in a few seconds; if it keeps failing, tell the user the sales database is unavailable right now.`,
      );
    }
  };
}

/**
 * Thrown inside a tool (often mid-transaction, so the transaction rolls back)
 * when the input can't be used: an unknown customer, a product that doesn't
 * exist. withErrorHandling turns it into a tool error with this message, which
 * should say what was wrong and how to fix it.
 */
export class InputProblem extends Error {}

/** The Postgres SQLSTATE code if there is one, otherwise just the error's class name. */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  return error instanceof Error ? error.name : "unknown";
}
