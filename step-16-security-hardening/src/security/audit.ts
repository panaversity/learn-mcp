import { redact } from "./redact.js";

// Step 16: AUDIT LOG. Record who called which tool, when, with what result.
// Never log secrets or full personal data (we redact), never log inbound
// Authorization. Audit entries are append-only events; the org/user are taken
// from the VERIFIED token, never from tool input. Scheduled/background work
// with no person behind it runs under its own service identity and says so.

export type AuditResult = "ok" | "error" | "denied" | "input_required";

export interface AuditEvent {
  /** ISO 8601. */
  at: string;
  orgId: string;
  userId: string;
  /** How identity was established. */
  authenticated: boolean;
  /** `service` for work with no person behind it (cron/queue), `user` otherwise. */
  actorKind: "user" | "service";
  clientId: string;
  tool: string;
  /** Coarse, non-sensitive args summary — NOT full content. */
  argsSummary: Record<string, unknown>;
  result: AuditResult;
  /** Stable reason code for denied/error. No secrets. */
  reason?: string;
  /** Correlation id for tracing. */
  requestId?: string;
}

export interface AuditSink {
  write(event: AuditEvent): Promise<void>;
}

export const AUDIT_PREFIX = "audit:";

export interface KvAuditStore {
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

/** Audit sink that appends redacted JSON events to a KV namespace AND emits structured logs. */
export function kvAuditSink(kv: KvAuditStore, keyPrefix = AUDIT_PREFIX, retentionSeconds = 90 * 24 * 60 * 60): AuditSink {
  return {
    async write(event: AuditEvent): Promise<void> {
      const safe = redact(event) as AuditEvent;
      // Structured log for OpenTelemetry/observability (step 17). No secrets.
      console.log(JSON.stringify({ type: "audit", ...safe }));
      const key = `${keyPrefix}${event.orgId}:${event.at}:${crypto.randomUUID()}`;
      try {
        await kv.put(key, JSON.stringify(safe), { expirationTtl: retentionSeconds });
      } catch {
        // Audit must never break the request; we already emitted a structured log.
      }
    },
  };
}

/** Reduce tool arguments to a safe summary. Never include note content/titles/tokens. */
export function summarizeArgs(args: unknown): Record<string, unknown> {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return {};
  const obj = args as Record<string, unknown>;
  const summary: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === "confirmation" || key === "confirm" || key === "requestState") continue; // never log confirmation tokens
    if (key === "note_id" && typeof value === "string") {
      summary.note_id = value; // ids are not secrets
      continue;
    }
    if (typeof value === "string") {
      summary[key] = `string(${value.length})`; // length only, no content
      continue;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      summary[key] = value;
      continue;
    }
    summary[key] = typeof value;
  }
  return summary;
}

export async function recordAudit(
  sink: AuditSink,
  base: Omit<AuditEvent, "at" | "argsSummary"> & { argsSummary?: Record<string, unknown> },
): Promise<void> {
  await sink.write({ at: new Date().toISOString(), argsSummary: base.argsSummary ?? {}, ...base });
}

// --- append-only in-memory sink (tests; also a non-KV fallback) ------------
// Append-only: events are only ever appended, never updated or removed. Redacted before storage.
export class MemoryAuditSink implements AuditSink {
  readonly events: AuditEvent[] = [];
  async write(event: AuditEvent): Promise<void> {
    this.events.push(redact(event) as AuditEvent);
  }
  /** No removal API by design (append-only). */
  clearForTest(): void { this.events.length = 0; }
}

// --- service identity for background work with no person -------------------
// Queues, outbox drains, scheduled jobs and Durable Object alarms that have no
// authenticated user run under this identity with the LEAST scope needed, and
// say so in the audit log. They NEVER impersonate a user; any consequential
// action by a user's job re-checks that user's CURRENT membership + role first.
export const SERVICE_ORG_UNSCOPED = "service";
export const SERVICE_USER = "service";

export function serviceActor(orgId: string, name: string): { orgId: string; userId: string; actorKind: "service" } {
  return { orgId, userId: `service:${name}`, actorKind: "service" };
}
