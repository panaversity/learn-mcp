import { tracing } from "cloudflare:workers";
import type { CallToolResult, InputRequiredResult } from "@modelcontextprotocol/server";
import { missingScope, type StockroomScope } from "../auth/scopes";
import { markUntrusted, UNTRUSTED_SOURCES } from "../security/untrusted";
import { audit, tenantOf, type AuditOutcome } from "../security/audit";
import { errorCode } from "../security/redact";
import { withSpan } from "../observability/spans";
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
  // Step 16: or input_required, when a destructive tool asks the user to confirm.
  handler: (args: Args, ctx?: Ctx) => Promise<CallToolResult | InputRequiredResult>,
  options: { writes?: boolean; scope?: StockroomScope; tenant?: TenantContext; checkWith?: string } = {},
): (args: Args, ctx?: Ctx) => Promise<CallToolResult | InputRequiredResult> {
  // Step 16 (SECURITY.md R9): one audit line per tool call, whatever happened
  // (src/security/audit.ts). Who comes from the request's tenant context, never
  // from the arguments, and the line holds no arguments or results.
  // Step 17 (OBSERVABILITY.md): the same line is the structured tool-call log
  // (tool, user, duration, outcome, and error_type when it didn't succeed), and
  // the call runs inside a "tool <name>" span, so a trace shows every database,
  // queue and Workflow call this tool made beneath it.
  return async (args, ctx) => {
    const tenant = tenantOf(ctx) ?? options.tenant ?? null;
    const failure: { code?: string } = {};
    const run = runTool(toolName, handler, options, failure);
    const started = Date.now();
    let outcome: AuditOutcome = "failed";
    try {
      return await withSpan(`tool ${toolName}`, { "mcp.tool.name": toolName, "stockroom.org_id": tenant?.orgId, "stockroom.request_id": tenant?.requestId }, async () => {
        const result = await run(args, ctx);
        outcome = outcomeOf(result);
        tracing.getActiveSpan()?.setAttribute("stockroom.outcome", outcome);
        return result;
      });
    } finally {
      audit({ tenant, tool: toolName, outcome, durationMs: Date.now() - started, errorType: errorTypeOf(outcome, failure.code) });
    }
  };
}

/** What a tool's answer means, for the audit log. Our own messages start in a fixed way. */
function outcomeOf(result: CallToolResult | InputRequiredResult): AuditOutcome {
  if ("resultType" in result) return result.resultType === "input_required" ? "confirmation_needed" : "task";
  if (!result.isError) return "ok";
  const first = result.content?.[0];
  const text = first?.type === "text" ? first.text : "";
  if (text.startsWith("Confirmation needed")) return "confirmation_needed";
  if (text.startsWith("Rate limit reached")) return "rate_limited";
  if (text.startsWith("Forbidden")) return "forbidden";
  if (text.includes("failed because the") && text.includes("temporary problem")) return "failed";
  return "error";
}

/**
 * Step 17: what kind of failure, for the log, from a fixed vocabulary (the
 * outcome itself for a refusal, the SQLSTATE or error class for a crash).
 * Undefined when the tool did its job.
 */
function errorTypeOf(outcome: AuditOutcome, code: string | undefined): string | undefined {
  if (outcome === "ok" || outcome === "confirmation_needed" || outcome === "task") return undefined;
  if (outcome === "failed") return code ?? "unknown";
  return outcome === "error" ? "tool_error" : outcome;
}

function runTool<Args, Ctx>(
  toolName: string,
  handler: (args: Args, ctx?: Ctx) => Promise<CallToolResult | InputRequiredResult>,
  options: { writes?: boolean; scope?: StockroomScope; tenant?: TenantContext; checkWith?: string },
  failure: { code?: string },
): (args: Args, ctx?: Ctx) => Promise<CallToolResult | InputRequiredResult> {
  return async (args, ctx) => {
    // Step 16: the token's scope, checked before anything else (src/auth/scopes.ts).
    // The tool's own requireScopes normally refuses first, with an HTTP 403;
    // this is the second guard, so no path to a tool skips the check.
    if (options.scope) {
      const refusal = missingScope(ctx, options.scope, toolName);
      if (refusal) return refusal;
    }
    // Step 11: every write tool checks the user's rate limit first, before it
    // touches anything, so a refused call changes nothing.
    // Step 16: the tenant comes from the request too, so no write tool skips
    // the limit by not passing it in its options.
    const writer = options.tenant ?? tenantOf(ctx);
    if (options.writes && writer) {
      const refusal = await checkWriteLimit(toolName, writer);
      if (refusal) return refusal;
    }
    try {
      const result = await handler(args, ctx);
      // Step 16 (SECURITY.md R1): a result carrying outsider-written text says
      // so (src/security/untrusted.ts). Errors, forms and tasks are left as they are.
      const sources = UNTRUSTED_SOURCES[toolName];
      if (sources && !result.isError && !("resultType" in result)) return markUntrusted(result as CallToolResult, sources);
      return result;
    } catch (error) {
      // A problem the tenant can fix (an unknown product, say): its message is meant for the model.
      if (error instanceof InputProblem) return toolError(error.message);
      // Log who (company, user, request), which tool and how it failed, never
      // the data: no rows, SQL, messages or connection strings (book lesson 19.10). A Postgres error's message and
      // detail can quote row values ("Key (org_id, email)=(...) already exists"),
      // so only its five-character SQLSTATE code is kept, e.g. 42501 for a
      // refused permission or 23505 for a duplicate key.
      const tenant = options.tenant ?? tenantOf(ctx);
      failure.code = errorCode(error);
      console.error(JSON.stringify({ event: "tool_error", tool: toolName, org_id: tenant?.orgId, user_id: tenant?.userId, request_id: tenant?.requestId, outcome: "error", code: failure.code }));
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
