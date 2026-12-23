/**
 * Step 16 (SECURITY.md R10): what of an error may go in a log line.
 *
 * Never its message. A Postgres error's message and detail can quote row values
 * ("Key (org_id, email)=(...) already exists"), a driver error can quote the
 * connection string, and a fetch error can quote a URL with a token in it. So
 * logs keep only a code: the five-character SQLSTATE for a Postgres error
 * (e.g. 42501 for a refused permission, 23505 for a duplicate key), otherwise
 * the error's class name. That is enough to find the cause; the data stays out.
 */
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  return error instanceof Error ? error.name : "unknown";
}
