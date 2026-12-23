// Pure rate-limit constants, shared by the Durable Object and its tests.
// Kept apart from user-state.ts so the Node test pool can check them without importing
// `cloudflare:workers` (a Workers-runtime module).
export const RATE_WINDOW_MS = 60_000;
export const RATE_MAX_WRITES = 20;
