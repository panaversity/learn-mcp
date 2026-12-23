// Step 11: per-user write rate-limit constants.
// Kept in a pure module (no `cloudflare:workers` import) so plain Node tests and tooling can read them.
export const RATE_WINDOW_MS = 60_000; // one minute
export const RATE_MAX_WRITES = 20; // at most 20 write-tool calls per user per minute
