// Step 15/17: per-user rate-limit constants, split out of user-state.ts so Node-only tests (and anything else)
// can read them WITHOUT importing the `cloudflare:workers` Durable Object runtime. Re-exported by user-state.ts.
/** Per-user write budget window. */
export const RATE_WINDOW_MS = 60_000;
/** Exact max write-tool calls per user per window. */
export const RATE_MAX_WRITES = 20;
