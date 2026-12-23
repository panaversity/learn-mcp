// Provide the `cloudflare:workers` module types when Wrangler runtime-type generation is unavailable in this env.
declare module "cloudflare:workers" {
  export const env: any;
  export class DurableObject<E = any> {
    ctx: any;
    env: E;
    constructor(ctx: any, env: E);
  }
  export class WorkerEntrypoint<E = any> { ctx: any; env: E; constructor(ctx: any, env: E); }
  export const exports: any;
}
