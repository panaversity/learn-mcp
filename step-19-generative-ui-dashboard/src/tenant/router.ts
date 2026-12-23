// Step 07 tenant router. The ONE place that turns a TenantContext into the right database connection.
// Tools NEVER know which tier a company is; they call router.forTenant(ctx, fn) (or the sales forTenant).
//   shared    -> shared Hyperdrive (env.HYPERDRIVE) + shared schema + RLS (app.tenant_id per transaction)
//   enterprise-> dedicated Hyperdrive (own binding/name from `tenants.database_binding_name`) -> own Neon database,
//                SAME numbered migrations applied. 
// Routing uses org_id from the verified token; never tool input. No cross-tenant connection.
import { forTenant, connectHyperdrive, type ConnectionFactory, type HyperdriveLike, type TxQueryable } from "../sales/db.js";
import type { TenantContext } from "./tenant.js";

/** A `tenants` row: routing metadata. NOT business data; connector can read it under RLS for own org. */
export interface TenantRecord { org_id: string; tier: string; database_binding_name: string; }

/** Minimal env surface the router needs. */
export interface RouterEnv {
  HYPERDRIVE: HyperdriveLike;                                   // shared
  [key: string]: unknown;                                       // enterprise own bindings, e.g. HYPERDRIVE_ENT_<X>
}

export interface TenantRouter {
  /** Resolve a connection factory for this tenant. Tools don't see which tier. */
  connectFor(ctx: TenantContext): Promise<ConnectionFactory>;
  /** Run `fn` inside forTenant on the correct database. */
  forTenant<T>(ctx: TenantContext, fn: (db: TxQueryable) => Promise<T>): Promise<T>;
}

const SHARED_BINDING = "HYPERDRIVE";

export function createTenantRouter(env: RouterEnv): TenantRouter {
  async function connectFor(ctx: TenantContext): Promise<ConnectionFactory> {
    const hd = await resolveHyperdrive(env, ctx);
    return () => connectHyperdrive(hd);
  }
  return {
    connectFor,
    async forTenant<T>(ctx: TenantContext, fn: (db: TxQueryable) => Promise<T>): Promise<T> {
      const connect = await connectFor(ctx);
      // reuse Step-06 forTenant: BEGIN + set_config('app.tenant_id',$1,true) + COMMIT/ROLLBACK
      return forTenant({ orgId: ctx.orgId, connect }, fn);
    },
  };
}

async function resolveHyperdrive(env: RouterEnv, ctx: TenantContext): Promise<HyperdriveLike> {
  if (ctx.tier === "enterprise") {
    // enterprise company -> its own Hyperdrive -> its own Neon database. binding name from tenants; never input.
    const bindingName = await enterpriseBindingName(env, ctx);
    const hd = env[bindingName] as HyperdriveLike | undefined;
    if (!hd || typeof hd.connectionString !== "string") throw new Error("enterprise Hyperdrive binding not configured");
    return hd;
  }
  return env.HYPERDRIVE; // shared tier
}

async function enterpriseBindingName(env: RouterEnv, ctx: TenantContext): Promise<string> {
  // Prefer explicit per-request value already on ctx; else default convention. NEVER from tool input.
  const explicit = ctx.databaseBindingName;
  if (explicit) return explicit;
  return `HYPERDRIVE_ENT_${sanitizeBinding(ctx.orgId)}`;
}

function sanitizeBinding(s: string): string { return s.toUpperCase().replace(/[^A-Z0-9]/g, "_"); }

export const SHARED_HYPERDRIVE_BINDING = SHARED_BINDING;
