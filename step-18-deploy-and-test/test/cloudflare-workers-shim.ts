// Runtime shim for node (non-Workers) tests: `cloudflare:workers` is provided by the Workers runtime in production.
export class DurableObject<E = unknown> {
  ctx: unknown;
  env: E;
  constructor(ctx: unknown, env: E) { this.ctx = ctx; this.env = env; }
}
export class WorkerEntrypoint<E = unknown> { ctx: unknown; env: E; constructor(ctx: unknown, env: E) { this.ctx = ctx; this.env = env; } }
export const env: Record<string, unknown> = {};
