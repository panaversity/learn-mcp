// Node-only stub for the Workers runtime module `cloudflare:workers`.
// The Node test pool can't load the real module; tests that import a Durable Object or Workflow
// module only need the base classes to exist so the pure helpers beside them can be tested.
export class DurableObject<Env = unknown> {
  ctx: any; // `any`: mirrors the runtime's DurableObjectState without pulling Workers types into Node.
  env: Env;
  constructor(ctx: any, env: Env) { this.ctx = ctx; this.env = env; }
}

export class WorkflowEntrypoint<Env = unknown, Params = unknown> {
  ctx: any; // `any`: mirrors the runtime's WorkflowEntrypointContext in Node.
  env: Env;
  constructor(ctx: any, env: Env) { this.ctx = ctx; this.env = env; }
  async run(_event: { payload: Params }, _step: unknown): Promise<unknown> {
    throw new Error("not implemented in the Node test stub");
  }
}
