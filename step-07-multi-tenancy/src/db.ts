// Business database (Neon Postgres) helpers.
// D1 stays for auth only; this module owns all business data access.
// Production connects through Cloudflare Hyperdrive (pooled connections to Neon).
// Local dev uses NEON_DB_URL pointed at the step-07-dev branch.
import { Pool } from "pg";

export type BusinessEnv = {
  NEON_DB_URL?: string;
  HYPERDRIVE?: { connectionString: string };
};

export function getPool(env: BusinessEnv): Pool {
  // Prefer Hyperdrive in production, fall back to NEON_DB_URL for local dev.
  let connectionString: string;
  if (env.HYPERDRIVE?.connectionString) {
    connectionString = env.HYPERDRIVE.connectionString;
  } else if (env.NEON_DB_URL) {
    connectionString = env.NEON_DB_URL;
  } else {
    throw new Error(
      "No database connection available. Set HYPERDRIVE binding (production) or NEON_DB_URL secret (local dev)."
    );
  }
  const pool = new Pool({ connectionString, max: 5 });
  // Log a dropped connection instead of letting it become an unhandled rejection.
  pool.on("error", (err: Error) => {
    console.error("Unhandled pg client error (logged, not crashing):", err);
  });
  return pool;
}

// Run fn inside a transaction with app.tenant_id set so RLS policies apply.
// set_config(..., true) lasts only for this transaction, so a pooled connection
// never leaks one company's setting to the next request (book lesson 19.9).
export async function withTenant<T>(
  pool: import("pg").Pool,
  orgId: string,
  fn: (client: import("pg").PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
