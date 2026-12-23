import type { Tier } from "../tenant/context";
import { forTenant } from "./tenant";

/**
 * The tenant router (TENANCY.md): the ONE place that knows where a company's
 * data lives. Everything else asks it for "this tenant's database" and never
 * learns which tier that is.
 *
 *   shared tier     -> env.HYPERDRIVE, the shared Neon database, shared tables
 *                      with row-level security
 *   dedicated tier  -> the company's own Neon database (its own project), through
 *                      its own Hyperdrive binding, e.g. env.HYPERDRIVE_ENTERPRISE
 *
 * Either way the tools then run their queries through forTenant(), which sets
 * the company for one transaction. A dedicated database has the same schema and
 * the same row-level security, so a wrong catalog row could at worst show a
 * company an empty database, never another company's rows.
 */

/** Where one company's data lives: its tier, and the Hyperdrive binding to reach it. */
export type Placement = { tier: Tier; databaseBinding: string };

const SHARED_BINDING = "HYPERDRIVE";
// The only binding names the router will ever use: HYPERDRIVE, or HYPERDRIVE_<NAME>.
const BINDING_NAME = /^HYPERDRIVE(_[A-Z0-9_]+)?$/;

/** The company's database can't be reached because the deployment is missing its binding. */
export class TenantDatabaseUnavailable extends Error {}

/**
 * Looks up the company in the tenants catalog (migration 0007), on the shared
 * database. No row means the default: the shared tier. Runs once per request,
 * from resolveTenant().
 */
export async function placementOf(env: Env, orgId: string): Promise<Placement> {
  const row = await forTenant(
    { tenant: { orgId }, databaseUrl: env.HYPERDRIVE.connectionString },
    async (db) =>
      (await db.query<{ tier: Tier; database_binding: string | null }>("select tier, database_binding from tenants where org_id = $1", [orgId]))
        .rows[0],
    { readOnly: true },
  );
  const placement: Placement =
    row?.tier === "dedicated" && row.database_binding
      ? { tier: "dedicated", databaseBinding: row.database_binding }
      : { tier: "shared", databaseBinding: SHARED_BINDING };
  // Check now, before any tool runs, that this deployment can reach it: a
  // missing binding is a configuration error, reported as one, never a silent
  // fall back to the shared database.
  databaseUrlFor(env, placement);
  return placement;
}

/** The router itself: the connection string of the tenant's database. */
export function databaseUrlFor(env: Env, placement: Pick<Placement, "databaseBinding">): string {
  const name = placement.databaseBinding;
  // Env has no index signature; read the binding by name, then check it really is a Hyperdrive binding.
  const binding = BINDING_NAME.test(name) ? (env as unknown as Record<string, unknown>)[name] : undefined;
  const connectionString = (binding as { connectionString?: unknown } | undefined)?.connectionString;
  if (typeof connectionString !== "string") {
    throw new TenantDatabaseUnavailable(`This company's database (${name}) isn't configured on this server.`);
  }
  return connectionString;
}
