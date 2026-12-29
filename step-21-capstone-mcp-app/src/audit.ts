import { forTenant, safePostgresErrorSummary } from "./postgres";
import type { ToolTenantContext } from "./tenant";

/**
 * The audit trail for tool calls: who (user and company), which tool, when,
 * how long and the outcome. It deliberately stores no arguments, no result
 * text and no error messages, so it can never hold a secret or full personal
 * data - the schema has no column for them.
 */
export type AuditOutcome = "ok" | "tool_error" | "input_required" | "protocol_error";

const MAX_TOOL_NAME = 100;

/** The tool name of a tools/call body, or null for any other method. */
export function auditToolName(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const request = body as { method?: unknown; params?: { name?: unknown } };
  if (request.method !== "tools/call") return null;
  const name = typeof request.params?.name === "string" ? request.params.name : "unknown";
  return name.slice(0, MAX_TOOL_NAME);
}

function outcomeOfMessage(message: unknown): AuditOutcome {
  if (!message || typeof message !== "object") return "protocol_error";
  if ((message as { error?: unknown }).error !== undefined) return "protocol_error";
  const result = (message as { result?: { isError?: unknown; resultType?: unknown } }).result;
  if (result?.resultType === "input_required") return "input_required";
  if (result?.isError === true) return "tool_error";
  return result !== undefined ? "ok" : "protocol_error";
}

/**
 * The outcome of one tools/call response, read from a copy of the body.
 * Only called for tools/call exchanges, which are single-shot; long-lived SSE
 * methods are never audited, so this read always terminates.
 */
export async function auditOutcome(response: Response): Promise<AuditOutcome> {
  if (response.status === 401 || response.status === 403) return "protocol_error";
  try {
    const text = await response.clone().text();
    const data = response.headers.get("content-type")?.includes("text/event-stream")
      ? text.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim()
      : text;
    if (!data) return "protocol_error";
    const parsed: unknown = JSON.parse(data);
    return outcomeOfMessage(Array.isArray(parsed) ? parsed[0] : parsed);
  } catch {
    return "protocol_error";
  }
}

/**
 * Append one entry. An audit failure is logged safely and never breaks the
 * tool call: the server keeps serving, and the gap is visible in the logs.
 */
export async function recordToolAudit(params: {
  connectionString: string;
  tenant: ToolTenantContext;
  tool: string;
  outcome: AuditOutcome;
  durationMs: number;
}): Promise<void> {
  try {
    await forTenant(params.tenant, params.connectionString, async (client) => {
      await client.query(
        `INSERT INTO public.audit_log (org_id, user_id, tool, outcome, duration_ms)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          params.tenant.orgId,
          params.tenant.userId,
          params.tool,
          params.outcome,
          Math.max(0, Math.round(params.durationMs))
        ]
      );
    });
  } catch (error) {
    console.error("Could not record the tool audit entry:", safePostgresErrorSummary(error));
  }
}

export async function recordServiceAudit(params: {
  connectionString: string;
  orgId: string;
  userId: string | null;
  tool: string;
  outcome: AuditOutcome;
  durationMs?: number;
  action?: string;
  targetType?: string;
  targetId?: string;
  detail?: Record<string, string | number | boolean | null>;
}): Promise<void> {
  try {
    await forTenant({ orgId: params.orgId }, params.connectionString, async (client) => {
      await client.query(
        `INSERT INTO public.audit_log (org_id, user_id, tool, outcome, duration_ms, action, target_type, target_id, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
        [
          params.orgId,
          params.userId,
          params.tool.slice(0, MAX_TOOL_NAME),
          params.outcome,
          Math.max(0, Math.round(params.durationMs ?? 0)),
          (params.action ?? "").slice(0, 100),
          (params.targetType ?? "").slice(0, 60),
          (params.targetId ?? "").slice(0, 120),
          JSON.stringify(params.detail ?? {})
        ]
      );
    });
  } catch (error) {
    console.error("Could not record the service audit entry:", safePostgresErrorSummary(error));
  }
}
