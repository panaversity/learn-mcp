import type { CallToolResult } from "@modelcontextprotocol/server";
import { userStateFor } from "../state";
import { WRITE_LIMIT } from "../state/user-state";
import type { TenantContext } from "../tenant";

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
export function withErrorHandling<Args, Ctx = unknown>(
  toolName: string,
  // Step 14: the handler also gets the request context (ctx), which
  // generate_sales_report reads to see whether the client supports Tasks.
  handler: (args: Args, ctx?: Ctx) => Promise<CallToolResult>,
  options: { writes?: boolean; tenant?: TenantContext; checkWith?: string } = {},
): (args: Args, ctx?: Ctx) => Promise<CallToolResult> {
  return async (args, ctx) => {
    // Step 11: every write tool checks the user's rate limit first, before it
    // touches anything, so a refused call changes nothing.
    if (options.writes && options.tenant) {
      const refusal = await checkWriteLimit(toolName, options.tenant);
      if (refusal) return refusal;
    }
    try {
      return await handler(args, ctx);
    } catch (error) {
      // A problem the tenant can fix (an unknown product, say): its message is meant for the model.
      if (error instanceof InputProblem) return toolError(error.message);
      // Log who (company, user, request), which tool and how it failed, never
      // the data: no rows, SQL, messages or connection strings (book lesson 19.10). A Postgres error's message and
      // detail can quote row values ("Key (org_id, email)=(...) already exists"),
      // so only its five-character SQLSTATE code is kept, e.g. 42501 for a
      // refused permission or 23505 for a duplicate key.
      const { tenant } = options;
      console.error(JSON.stringify({ event: "tool_error", tool: toolName, org_id: tenant?.orgId, user_id: tenant?.userId, request_id: tenant?.requestId, outcome: "error", code: errorCode(error) }));
      return toolError(
        options.writes
          ? // A write's transaction rolls back on any error, but if the failure hit
            // during COMMIT we can't be sure, so the model checks before retrying.
            `${toolName} failed because the database had a temporary problem, and most likely nothing was saved. Before trying again, check with ${options.checkWith ?? "list_orders"} whether it was saved, so it isn't done twice. If it keeps failing, tell the user the sales database is unavailable right now.`
          : `${toolName} failed because the sales database had a temporary problem. This tool only reads, so nothing was changed. Try the same call again in a few seconds; if it keeps failing, tell the user the sales database is unavailable right now.`,
      );
    }
  };
}

/**
 * Step 11: the per-user write limit (WRITE_LIMIT calls per minute), counted in
 * the user's own UserState Durable Object. Returns the tool error to send back,
 * or null if the call may go ahead.
 *
 * The error says exactly when to try again, so the model can tell the user
 * instead of retrying in a loop (a retry before then is refused too, but isn't
 * counted). If the object can't be reached, the write is refused (fail
 * closed): a limit that switches off whenever its store is slow isn't a limit.
 */
async function checkWriteLimit(toolName: string, tenant: TenantContext): Promise<CallToolResult | null> {
  let slot;
  try {
    slot = await userStateFor(tenant).takeWriteSlot();
  } catch (error) {
    console.error(JSON.stringify({ event: "rate_limit_unavailable", tool: toolName, org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, code: errorCode(error) }));
    return toolError(`${toolName} was not run, because the server couldn't check your write limit just now. Nothing was changed. Try the same call again in a few seconds.`);
  }
  if (slot.ok) return null;
  console.log(JSON.stringify({ event: "rate_limited", tool: toolName, org_id: tenant.orgId, user_id: tenant.userId, request_id: tenant.requestId, retry_after_s: slot.retryAfterSeconds }));
  return toolError(
    `Rate limit reached: each user may make at most ${WRITE_LIMIT} changes (write tool calls) per minute. ${toolName} was not run and nothing was changed. ` +
      `Try again in ${slot.retryAfterSeconds} seconds (after ${slot.retryAt}). Don't retry before then; tell the user to wait if they are waiting on this. Read-only tools still work meanwhile.`,
  );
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

/**
 * The 403-style refusal for an admin-only tool, or null if the caller is an
 * admin. The role was read from the database for THIS request (tenant
 * context), so a demoted admin is refused on their very next call.
 */
export function adminOnly(tenant: { role: string; orgName: string }, action: string): CallToolResult | null {
  if (tenant.role === "admin") return null;
  return toolError(
    `Forbidden (403): only admins of ${tenant.orgName} can ${action}, and you are a member. Ask one of the company's admins to do it. Don't retry this call.`,
  );
}
