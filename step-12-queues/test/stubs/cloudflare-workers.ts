// Node-only stub for the Workers runtime module `cloudflare:workers`.
// The Node test pool can't load the real module; tests that import a Durable Object
// module only need the base class to exist so the pure helpers beside it can be tested.
export class DurableObject<Env = unknown> {
  ctx: any; // `any`: mirrors the runtime's DurableObjectState without pulling Workers types into Node.
  env: Env;
  constructor(ctx: any, env: Env) { this.ctx = ctx; this.env = env; }
}
