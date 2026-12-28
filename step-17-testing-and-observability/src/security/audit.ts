import type { AuthInfo } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant";

/**
 * Step 16 (SECURITY.md R9): the audit log. One structured line per tool call,
 * and one per refused request, so "who changed this, and when?" has an answer.
 *
 *   { event: "audit", at, org_id, user_id, request_id, tool, outcome, duration_ms }
 *
 * What it never holds: arguments, results, names, emails, tokens or secrets.
 * Ids and a fixed vocabulary only, so the log itself can't leak a customer's
 * data or a credential, and can be kept longer than the data it describes.
 *
 * Where it goes: the Worker's logs (Workers Logs, `observability` in
 * wrangler.jsonc), searchable by event "audit". For a real client, send them
 * on with Logpush to storage the client controls, and keep them as long as
 * their contract says (SECURITY.md, "Audit log").
 */
export type AuditOutcome =
  | "ok" // the tool did what was asked
  | "error" // the tool answered with an error the model can act on (bad input, not found, refused by role)
  | "confirmation_needed" // a destructive tool asked the user to confirm (form or two-call)
  | "task" // started as a task (generate_sales_report)
  | "failed" // an unexpected failure (the database down)
  | "rate_limited"
  | "forbidden" // refused before the tool ran: no membership, or a missing scope
  | "unauthenticated"; // no valid token

export type AuditEntry = {
  tenant: Pick<TenantContext, "orgId" | "userId" | "requestId"> | null;
  /** The tool, or the JSON-RPC method for anything that isn't a tool call. */
  tool: string;
  outcome: AuditOutcome;
  durationMs?: number;
  /** Step 17: why it didn't succeed, from a fixed vocabulary (a SQLSTATE, an error class, or the outcome). */
  errorType?: string;
};

export function audit(entry: AuditEntry): void {
  console.log(
    JSON.stringify({
      event: "audit",
      at: new Date().toISOString(),
      org_id: entry.tenant?.orgId ?? null,
      user_id: entry.tenant?.userId ?? null,
      request_id: entry.tenant?.requestId ?? null,
      // Names come from our own registry or a header; cut short so a header can't fill the log.
      tool: entry.tool.slice(0, 100),
      outcome: entry.outcome,
      ...(entry.durationMs === undefined ? {} : { duration_ms: entry.durationMs }),
      ...(entry.errorType === undefined ? {} : { error_type: entry.errorType.slice(0, 60) }),
    }),
  );
}

/** The tenant context index.ts put in authInfo.extra for this request, if any. */
export function tenantOf(ctx: unknown): TenantContext | null {
  const authInfo = (ctx as { http?: { authInfo?: AuthInfo } } | undefined)?.http?.authInfo;
  const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
  return tenant ?? null;
}
