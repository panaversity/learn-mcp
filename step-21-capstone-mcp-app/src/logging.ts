import type { TenantContext } from "./tenant";

// One structured, single-line JSON log per tools/call request, picked
// up by Workers Logs. Never the call's arguments or its response body
// - both can carry customer data, policy text or email addresses -
// only who called what, how long it took, the HTTP status, and
// whether the request itself threw. Enough to search and count ("how
// many remove_member calls failed today?") without ever logging what
// AGENTS.md calls out as off-limits (secrets, full personal data).
interface ToolCallLogEntry {
  event: "tool_call";
  tool: string;
  orgId: string;
  userId: string;
  role: string;
  tier: string;
  durationMs: number;
  status?: number;
  outcome: "ok" | "error";
  errorType?: string;
}

export function logToolCall(entry: ToolCallLogEntry): void {
  console.log(JSON.stringify(entry));
}

export interface ToolCallRequest {
  id: unknown;
  toolName: string;
}

// Reads a tools/call request's id and tool name without consuming the
// real request body - `fetch()` passes a clone here and the unread
// original on to the real MCP handler. Returns undefined for
// anything that isn't a single tools/call JSON-RPC request (an SSE
// GET, a batched call, tools/list, ...) - this step doesn't log those,
// and billing.ts's plan/usage gate (step 20) only meters an actual
// tool call, not protocol housekeeping.
export async function extractToolCall(requestClone: Request): Promise<ToolCallRequest | undefined> {
  try {
    const body = await requestClone.json<{ id?: unknown; method?: string; params?: { name?: string } }>();
    if (body?.method === "tools/call" && typeof body.params?.name === "string") {
      return { id: body.id, toolName: body.params.name };
    }
  } catch {
    // Not a single JSON object (SSE stream, batch request, empty
    // body) - nothing to log a tool name for, and that's fine.
  }
  return undefined;
}

export function toolCallContext(ctx: TenantContext): Pick<ToolCallLogEntry, "orgId" | "userId" | "role" | "tier"> {
  return { orgId: ctx.orgId, userId: ctx.userId, role: ctx.role, tier: ctx.tier };
}
