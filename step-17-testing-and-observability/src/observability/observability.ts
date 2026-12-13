// Step 17 observability. Structured JSON logging + custom spans. Workers Logs + Workers Traces are enabled in
// wrangler.jsonc. HARD RULE: never log secrets or PII. We log opaque internal ids (userId/orgId), never emails,
// names, tokens, keys, connection strings, cookies, tool arguments, or tool results. Fields we emit are a fixed
// allow-list; `scrub()` is defence-in-depth on anything free-form. See OBSERVABILITY.md.
//
// Every tool call emits ONE structured JSON line `event:"mcp.tool_call"` with:
//   tool, userId (opaque internal id, never email/name), durationMs, result ("ok"|"error"|"rejected"),
//   errorType (null on success), requestId, orgId (opaque internal id), timestamp. Nothing else.

export type LogLevel = "debug" | "info" | "warn" | "error";

export type ToolCallResult = "ok" | "error" | "rejected";

/** One structured log line. Emitted as a single JSON object on stdout (Workers Logs picks it up). */
export interface StructuredLog {
  timestamp: string;
  level: LogLevel;
  event: string;
  [key: string]: unknown;
}

/** Fixed allow-list for tool-call logs. NOTHING else is ever added. */
export interface ToolCallLog {
  event: "mcp.tool_call";
  tool: string;
  userId: string; // opaque internal user id; never email/name/PII
  orgId: string | null; // opaque internal company id; not secret; never from tool input
  requestId: string;
  durationMs: number;
  result: ToolCallResult;
  errorType: string | null; // e.g. "OrderValidationError"; never message text, row data, or secrets
}

// ------------------------------------------------------------------ secret/PII scrubbing ----
// Keys whose values must never reach logs. Matched case-insensitively against the key name.
const FORBIDDEN_KEY = /(secret|password|passwd|token|api[_-]?key|apikey|authorization|auth[_-]?header|cookie|credential|private[_-]?key|connection[_-]?string|conninfo|dsn|session[_-]?id|email|e[-_]?mail|phone|address|ssn|dob|card[_-]?number|cvv)/i;

/** Redact forbidden keys recursively; cap depth + string length. Used only for anything free-form. */
export function scrub(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (value == null) return value;
  if (typeof value === "string") return value.length > 500 ? value.slice(0, 500) + "…" : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrub(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY.test(k)) { out[k] = "[redacted]"; continue; }
      out[k] = scrub(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/** error TYPE only (class name / code), never message text (messages can embed row data or secrets). */
export function errorTypeOf(err: unknown): string {
  if (err == null) return "UnknownError";
  if (typeof err === "string") return "StringError";
  const e = err as { name?: unknown; code?: unknown; constructor?: { name?: string } };
  const name = typeof e.name === "string" && e.name.length > 0 ? e.name : undefined;
  const ctor = e.constructor?.name;
  const code = typeof e.code === "string" ? e.code : undefined;
  return name ?? ctor ?? code ?? "Error";
}

// ------------------------------------------------------------------ emit ----
let sink: (line: string) => void = (line) => { console.log(line); };
/** Test seam: capture emitted lines instead of printing. */
export function setLogSink(fn: ((line: string) => void) | null): void { sink = fn ?? ((line) => console.log(line)); }

export function emit(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  const record: StructuredLog = { timestamp: new Date().toISOString(), level, event, ...(scrub(fields) as Record<string, unknown>) };
  try { sink(JSON.stringify(record)); } catch { /* logging must never throw into a tool call */ }
}

export function logToolCall(log: Omit<ToolCallLog, "event">): void {
  const record: ToolCallLog = { event: "mcp.tool_call", ...log };
  // re-assert the allow-list; no arguments/results are ever passed in.
  emit("info", record.event, {
    tool: record.tool,
    userId: record.userId,
    orgId: record.orgId,
    requestId: record.requestId,
    durationMs: record.durationMs,
    result: record.result,
    errorType: record.errorType,
  });
}

// ------------------------------------------------------------------ custom spans ----
// Span kinds: db.* (Postgres transaction, D1, KV), queue.* (send/consume), workflow.* (outbox drain, event
// consume, order-import). Emitted as structured `span.start` + `span.end` lines. Native Workers Traces are ALSO
// enabled in wrangler; these spans are visible in Workers Logs regardless. No secrets/PII in attributes.
export interface SpanAttributes { [key: string]: unknown; }

export async function withSpan<T>(name: string, attributes: SpanAttributes, fn: (span: { setAttribute(k: string, v: unknown): void }) => Promise<T>): Promise<T> {
  const spanId = crypto.randomUUID();
  const traceId = (attributes.traceId as string | undefined) ?? crypto.randomUUID();
  const base = { spanId, traceId, span: name, ...(scrub(attributes) as Record<string, unknown>) };
  emit("info", "span.start", base);
  const started = Date.now();
  let status: "ok" | "error" = "ok";
  let errorType: string | null = null;
  const extra: Record<string, unknown> = {};
  try {
    return await fn({ setAttribute(k, v) { extra[k] = scrub(v); } });
  } catch (err) {
    status = "error";
    errorType = errorTypeOf(err);
    throw err;
  } finally {
    emit(status === "ok" ? "info" : "error", "span.end", { ...base, ...(scrub(extra) as Record<string, unknown>), durationMs: Date.now() - started, status, errorType });
  }
}
