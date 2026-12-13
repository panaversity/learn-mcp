// Node-pool stub for `cloudflare:workers` (only `DurableObject` is needed; no runtime in node tests).
export class DurableObject {
  ctx;
  env;
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}
export default { DurableObject };
