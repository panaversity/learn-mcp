// Step 17 (Step 06 heritage) TENANT data access. THIS IS THE ONLY PLACE a transaction is opened and the tenant
// is set. The `pg` database driver is imported ONLY here; no tool ever imports `pg`. See ARCHITECTURE.md.
//
// - Hyperdrive pools connections; the Worker still speaks plain Postgres (`pg`) to env.HYPERDRIVE.connectionString.
// - ONE connection per tool call; forTenant() wraps it in a transaction.
// - Row-level security backstop: every business query also filters org_id, and Postgres enforces it again.
// - Tenant context is set ONCE per transaction: set_config('app.tenant_id', $1, true) -- transaction-local, so a
//   pooled connection can never carry one company's setting into another call (book lesson 19.9).
// - org_id comes ONLY from the verified token (caller.orgId); it is NEVER a tool input and never from model data.
// - Connection strings and row data are NEVER logged or placed in error messages.
import pg from "pg";
import { withSpan } from "../observability/observability.js";

const { Client } = pg;

/** Minimal Postgres surface we depend on. `rows` is untyped SQL output. */
export interface QueryResultLike {
  // `any`: raw Postgres rows; callers map them into typed structures immediately.
  rows: any[];
  rowCount?: number | null;
}

/** Anything that can run a parameterized query (pg.Client, pg.Pool, a test double). */
export interface SqlClient {
  query(text: string, params?: unknown[]): Promise<QueryResultLike>;
}

/** Backwards-compatible name used by the Step 05 read-only tools. */
export type Queryable = SqlClient;
/** A queryable bound to an open transaction. */
export type TxQueryable = SqlClient;

/** Cloudflare Hyperdrive binding shape (only what we read). */
export interface HyperdriveLike {
  connectionString: string;
}

/** Opens a fresh pg client. Connection string is consumed but never logged. */
export type ConnectionFactory = () => Promise<SqlClient & { end(): Promise<void> }>;

/** The custom GUC the RLS policies read. */
export const TENANT_SETTING = "app.tenant_id";

/** Context for forTenant(). orgId comes from the verified token; never from tool input. */
export interface TenantDbContext {
  /** Verified company id (caller.orgId). Fails closed if empty. */
  orgId: string;
  /** Pre-connected client (tests, or caller-managed). forTenant does NOT close it. */
  db?: SqlClient;
  /** Connection factory (production: Hyperdrive-backed pg client). forTenant opens AND closes it. */
  connect?: ConnectionFactory;
}

/** Connect a pg.Client. `connectionString` is required but its value is never shown. */
export async function connectPg(connectionString: string): Promise<pg.Client> {
  if (!connectionString) throw new Error("database connection string is not set (value not shown).");
  const client = new Client({ connectionString });
  // Required: a dropped connection must not become an unhandled crash. We log nothing about it.
  client.on("error", () => {});
  await client.connect();
  return client;
}

/** Connect through Cloudflare Hyperdrive. */
export async function connectHyperdrive(hyperdrive: HyperdriveLike): Promise<pg.Client> {
  return connectPg(hyperdrive.connectionString);
}

/**
 * Run `fn` inside ONE transaction scoped to the caller's company.
 *
 *   BEGIN;
 *   SELECT set_config('app.tenant_id', $1, true);   -- transaction-local, param-bound, verified org id
 *   ... fn(queries) ...
 *   COMMIT;                                          -- or ROLLBACK on any error (all-or-nothing)
 *
 * Signature: forTenant(ctx, fn). This is the ONLY place a transaction is opened / tenant is set;
 * every tool uses it. ctx.db (already-connected) OR ctx.connect (factory; opened+closed here).
 * Wrapped in a `db.transaction` custom span (Step 17 observability); never logs SQL values or secrets.
 */
export async function forTenant<T>(ctx: TenantDbContext, fn: (db: TxQueryable) => Promise<T>): Promise<T> {
  if (!ctx || typeof ctx.orgId !== "string" || ctx.orgId.length === 0) {
    throw new Error("forTenant requires a verified orgId (fails closed)."); // no tenant -> no access
  }
  const orgId = ctx.orgId;

  return withSpan("db.transaction", { db: "postgres" }, async () => {
    let owned: (SqlClient & { end?: () => Promise<void> }) | null = null;
    let db: SqlClient;
    if (ctx.db) {
      db = ctx.db;
    } else if (ctx.connect) {
      owned = await ctx.connect();
      db = owned;
    } else {
      throw new Error("forTenant requires a database connection or connection factory.");
    }

    await db.query("BEGIN");
    try {
      // transaction-local (third arg = true); value passed as a parameter, not string-interpolated.
      await db.query(`SELECT set_config('${TENANT_SETTING}', $1, true)`, [orgId]);
      const result = await fn(db);
      await db.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await db.query("ROLLBACK"); // all-or-nothing; original error is rethrown
      } catch {
        /* ignore rollback failure; surface the real cause */
      }
      throw err;
    } finally {
      if (owned && typeof owned.end === "function") await owned.end().catch(() => {});
    }
  });
}

/** Build a production TenantDbContext from a Hyperdrive binding + verified caller org. */
export function hyperdriveTenant(hyperdrive: HyperdriveLike, orgId: string): TenantDbContext {
  return { orgId, connect: () => connectHyperdrive(hyperdrive) };
}
