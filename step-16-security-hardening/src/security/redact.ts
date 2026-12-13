// Step 16: SECRETS hygiene. No secret (BETTER_AUTH_SECRET, CONFIRMATION_SECRET,
// API keys, access tokens, connection strings, passwords) may appear in code,
// logs, error messages, audit entries, or tool results. We redact defensively
// before anything is logged or returned, and we never log inbound Authorization.

const SENSITIVE_KEY = /(pass|secret|token|key|authorization|auth|credential|cookie|session|private|connection|conninfo|apikey|api_key|bearer)/i;

// Patterns that look like secrets even under an innocent key name.
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._\-+/=]+/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /\bpostgres(?:ql)?:\/\/[^\s"']+/gi, // connection string
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, // email (PII minimization in logs)
];

export const REDACTED = "[REDACTED]";

export function redactString(text: string): string {
  let out = text;
  for (const pattern of SECRET_VALUE_PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

/** Deep-redact an object for safe logging/audit. Cycles-safe. */
export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, seen));
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj)) {
    out[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(val, seen);
  }
  return out;
}

/** Never include these headers in logs. */
export const NEVER_LOG_HEADERS = ["authorization", "cookie", "set-cookie", "proxy-authorization", "x-api-key"];

export function redactHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = NEVER_LOG_HEADERS.includes(key.toLowerCase()) ? REDACTED : redactString(value);
  });
  return out;
}
